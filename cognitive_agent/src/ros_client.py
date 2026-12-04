"""Async WebSocket client for ROS 2 rosbridge v2 protocol (zero roslibpy)."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from typing import Any, Optional

import websockets
from websockets.asyncio.client import ClientConnection

from src.models.schemas import (
    EnuPoint3D,
    GeoPoint3D,
    MissionPlan,
    ReferenceOrigin,
    TelemetryFrame,
)

logger = logging.getLogger(__name__)


def make_fallback_telemetry(
    origin: Optional[ReferenceOrigin] = None,
    ros_connected: bool = False,
) -> TelemetryFrame:
    """Create a default IDLE TelemetryFrame at the reference origin."""
    ref = origin or ReferenceOrigin()
    return TelemetryFrame(
        timestamp_sec=time.time(),
        flight_state="IDLE",
        mission_id=None,
        active_waypoint_index=-1,
        total_waypoints=0,
        position_enu=EnuPoint3D(x=0.0, y=0.0, z=0.0),
        position_wgs84=GeoPoint3D(lat=ref.lat, lon=ref.lon, alt_agl=0.0),
        velocity_enu=EnuPoint3D(x=0.0, y=0.0, z=0.0),
        ground_speed_mps=0.0,
        heading_deg=0.0,
        gimbal_pitch_deg=0.0,
        battery_pct=100.0,
        ros_connected=ros_connected,
    )


class RosBridgeClient:
    """Native asyncio client talking rosbridge v2 JSON over websockets."""

    def __init__(
        self,
        url: Optional[str] = None,
        origin: Optional[ReferenceOrigin] = None,
        reconnect_delay_sec: float = 2.0,
    ) -> None:
        self.url: str = url or os.getenv("ROSBRIDGE_URL", "ws://localhost:9090")
        self.origin: ReferenceOrigin = origin or ReferenceOrigin()
        self.reconnect_delay_sec: float = reconnect_delay_sec

        self._ws: Optional[ClientConnection] = None
        self._connected: bool = False
        self._running: bool = False
        self._rx_task: Optional[asyncio.Task[None]] = None
        self._fallback_task: Optional[asyncio.Task[None]] = None
        self._subscribers: set[asyncio.Queue[TelemetryFrame]] = set()
        self._latest_telemetry: TelemetryFrame = make_fallback_telemetry(
            self.origin, ros_connected=False
        )

    @property
    def connected(self) -> bool:
        return self._connected

    @property
    def latest_telemetry(self) -> TelemetryFrame:
        return self._latest_telemetry

    def subscribe(self) -> asyncio.Queue[TelemetryFrame]:
        """Register a frontend WebSocket consumer queue."""
        queue: asyncio.Queue[TelemetryFrame] = asyncio.Queue(maxsize=32)
        self._subscribers.add(queue)
        self._push_to_queue(queue, self._latest_telemetry)
        return queue

    def unsubscribe(self, queue: asyncio.Queue[TelemetryFrame]) -> None:
        self._subscribers.discard(queue)

    @staticmethod
    def _push_to_queue(queue: asyncio.Queue[TelemetryFrame], frame: TelemetryFrame) -> None:
        if queue.full():
            try:
                queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            queue.put_nowait(frame)
        except asyncio.QueueFull:
            pass

    def _broadcast(self, frame: TelemetryFrame) -> None:
        self._latest_telemetry = frame
        for queue in list(self._subscribers):
            self._push_to_queue(queue, frame)

    async def start(self) -> None:
        if self._running:
            return
        self._running = True
        self._rx_task = asyncio.create_task(self._connection_loop(), name="rosbridge-rx")
        self._fallback_task = asyncio.create_task(
            self._fallback_heartbeat_loop(), name="rosbridge-fallback"
        )

    async def stop(self) -> None:
        self._running = False
        self._connected = False
        if self._ws is not None:
            try:
                await self._ws.close()
            except Exception:
                pass
            self._ws = None

        for task in (self._rx_task, self._fallback_task):
            if task is not None:
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        self._rx_task = None
        self._fallback_task = None

    async def _connection_loop(self) -> None:
        while self._running:
            try:
                async with websockets.connect(self.url, open_timeout=3.0) as ws:
                    self._ws = ws
                    self._connected = True
                    logger.info("Connected to rosbridge at %s", self.url)

                    # 1. Advertise command topic
                    await ws.send(
                        json.dumps(
                            {
                                "op": "advertise",
                                "topic": "/qeshet/mission_cmd",
                                "type": "std_msgs/msg/String",
                            }
                        )
                    )
                    # 2. Subscribe to telemetry topic (20 Hz -> 50ms throttle)
                    await ws.send(
                        json.dumps(
                            {
                                "op": "subscribe",
                                "topic": "/qeshet/telemetry_json",
                                "type": "std_msgs/msg/String",
                                "throttle_rate": 50,
                            }
                        )
                    )

                    async for raw_msg in ws:
                        self._handle_incoming_message(raw_msg)

            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("rosbridge connection unavailable (%s): %s", self.url, exc)
            finally:
                self._connected = False
                self._ws = None
                self._broadcast(make_fallback_telemetry(self.origin, ros_connected=False))

            if self._running:
                await asyncio.sleep(self.reconnect_delay_sec)

    async def _fallback_heartbeat_loop(self) -> None:
        """Emit 2 Hz fallback IDLE telemetry frames while disconnected from ROS."""
        while self._running:
            await asyncio.sleep(0.5)
            if not self._connected:
                self._broadcast(make_fallback_telemetry(self.origin, ros_connected=False))

    def _handle_incoming_message(self, raw_msg: str | bytes) -> None:
        try:
            text = raw_msg.decode("utf-8") if isinstance(raw_msg, bytes) else raw_msg
            envelope = json.loads(text)
            if (
                envelope.get("op") != "publish"
                or envelope.get("topic") != "/qeshet/telemetry_json"
            ):
                return
            msg_data = envelope.get("msg", {}).get("data")
            if not isinstance(msg_data, str):
                return

            parsed = TelemetryFrame.model_validate_json(msg_data)
            frame = parsed.model_copy(update={"ros_connected": True})
            self._broadcast(frame)
        except Exception as exc:
            logger.warning("Failed to parse rosbridge telemetry message: %s", exc)

    async def send_mission_command(
        self, command: str, mission: Optional[MissionPlan] = None
    ) -> bool:
        if not self._connected or self._ws is None:
            return False

        payload_str = json.dumps(
            {
                "command": command,
                "mission": mission.model_dump() if mission is not None else None,
            }
        )
        envelope = {
            "op": "publish",
            "topic": "/qeshet/mission_cmd",
            "msg": {"data": payload_str},
        }
        try:
            await self._ws.send(json.dumps(envelope))
            return True
        except Exception as exc:
            logger.warning("Failed to publish command '%s' to rosbridge: %s", command, exc)
            return False


class MockRosBridgeClient(RosBridgeClient):
    """In-memory mock rosbridge client for deterministic FastAPI unit tests."""

    def __init__(
        self,
        connected: bool = True,
        origin: Optional[ReferenceOrigin] = None,
    ) -> None:
        super().__init__(url="ws://mock-rosbridge:9090", origin=origin)
        self._connected = connected
        self._latest_telemetry = make_fallback_telemetry(
            self.origin, ros_connected=connected
        )
        self.sent_commands: list[dict[str, Any]] = []

    async def start(self) -> None:
        self._running = True

    async def stop(self) -> None:
        self._running = False

    async def send_mission_command(
        self, command: str, mission: Optional[MissionPlan] = None
    ) -> bool:
        if not self._connected:
            return False
        self.sent_commands.append(
            {
                "command": command,
                "mission": mission.model_dump() if mission is not None else None,
            }
        )
        if command == "LOAD_AND_START" and mission is not None:
            self._broadcast(
                self._latest_telemetry.model_copy(
                    update={
                        "timestamp_sec": time.time(),
                        "flight_state": "FLYING",
                        "mission_id": mission.mission_id,
                        "active_waypoint_index": 0,
                        "total_waypoints": len(mission.waypoints),
                        "ros_connected": True,
                    }
                )
            )
        return True
