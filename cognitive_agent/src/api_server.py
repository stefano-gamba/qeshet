"""FastAPI REST & WebSocket server for Qeshet Cognitive Agent (:8000)."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any, Optional
from uuid import uuid4

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import ValidationError

from src.geo.coordinates import enu_to_wgs84
from src.graph import get_configured_llm_mode, run_planner_graph
from src.models.schemas import (
    EnuPoint3D,
    GeoPoint3D,
    HealthResponse,
    MissionCommandRequest,
    MissionExecuteRequest,
    MissionPlan,
    PlanChatRequest,
    PlanChatResponse,
    PlanPrimitiveRequest,
)
from src.planners.corridor import generate_corridor_waypoints
from src.planners.grid import generate_grid_waypoints
from src.planners.orbit import generate_orbit_waypoints
from src.planners.validator import validate_and_finalize_mission
from src.ros_client import RosBridgeClient


def create_app(ros_client: Optional[RosBridgeClient] = None) -> FastAPI:
    """Create the FastAPI application with injectable RosBridgeClient."""

    @asynccontextmanager
    async def lifespan(app_instance: FastAPI) -> AsyncIterator[None]:
        client: RosBridgeClient = getattr(app_instance.state, "ros_client", None) or (
            ros_client or RosBridgeClient()
        )
        app_instance.state.ros_client = client
        await client.start()
        try:
            yield
        finally:
            await client.stop()

    app_instance = FastAPI(
        title="Qeshet Cognitive Agent API",
        version="1.0.0",
        lifespan=lifespan,
    )

    if ros_client is not None:
        app_instance.state.ros_client = ros_client

    app_instance.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def _get_ros_client() -> RosBridgeClient:
        client: Optional[RosBridgeClient] = getattr(app_instance.state, "ros_client", None)
        if client is None:
            client = RosBridgeClient()
            app_instance.state.ros_client = client
        return client

    @app_instance.get("/api/v1/health", response_model=HealthResponse)
    async def health() -> HealthResponse:
        client = _get_ros_client()
        return HealthResponse(
            status="ok",
            llm_mode=get_configured_llm_mode(),
            ros_connected=client.connected,
        )

    @app_instance.post("/api/v1/plan/primitive", response_model=MissionPlan)
    async def plan_primitive(request: PlanPrimitiveRequest) -> MissionPlan:
        origin = request.origin
        params = dict(request.params)
        poi: Optional[GeoPoint3D] = None

        try:
            if request.primitive_type == "orbit":
                raw_center = params.get("center_wgs84") or params.get("poi")
                if raw_center is not None:
                    center = GeoPoint3D.model_validate(raw_center)
                else:
                    default_pt = enu_to_wgs84(EnuPoint3D(x=0.0, y=40.0, z=0.0), origin)
                    center = GeoPoint3D(lat=default_pt.lat, lon=default_pt.lon, alt_agl=0.0)
                poi = center
                waypoints = generate_orbit_waypoints(
                    origin=origin,
                    center_wgs84=center,
                    radius_m=float(params.get("radius_m", 25.0)),
                    alt_agl=float(params.get("alt_agl", 35.0)),
                    end_alt_agl=(
                        float(params["end_alt_agl"])
                        if params.get("end_alt_agl") is not None
                        else None
                    ),
                    num_waypoints=int(params.get("num_waypoints", 12)),
                    speed_mps=float(params.get("speed_mps", 4.0)),
                    clockwise=bool(params.get("clockwise", True)),
                )
                mission_name = str(params.get("name", "Orbit Inspection"))

            elif request.primitive_type == "grid":
                polygon = params.get("polygon_wgs84") or []
                if len(polygon) < 3:
                    corners_enu = [
                        EnuPoint3D(x=10.0, y=10.0, z=0.0),
                        EnuPoint3D(x=90.0, y=10.0, z=0.0),
                        EnuPoint3D(x=90.0, y=70.0, z=0.0),
                        EnuPoint3D(x=10.0, y=70.0, z=0.0),
                    ]
                    polygon = [
                        {"lat": p.lat, "lon": p.lon}
                        for p in (enu_to_wgs84(c, origin) for c in corners_enu)
                    ]
                waypoints = generate_grid_waypoints(
                    origin=origin,
                    polygon_wgs84=polygon,
                    alt_agl=float(params.get("alt_agl", 40.0)),
                    spacing_m=float(params.get("spacing_m", 15.0)),
                    angle_deg=float(params.get("angle_deg", 0.0)),
                    speed_mps=float(params.get("speed_mps", 5.0)),
                    gimbal_pitch_deg=float(params.get("gimbal_pitch_deg", -90.0)),
                )
                mission_name = str(params.get("name", "Grid Photogrammetry Survey"))

            elif request.primitive_type == "corridor":
                path = params.get("path_wgs84") or []
                if len(path) < 2:
                    p0 = enu_to_wgs84(EnuPoint3D(x=0.0, y=10.0, z=0.0), origin)
                    p1 = enu_to_wgs84(EnuPoint3D(x=0.0, y=110.0, z=0.0), origin)
                    path = [
                        {"lat": p0.lat, "lon": p0.lon},
                        {"lat": p1.lat, "lon": p1.lon},
                    ]
                waypoints = generate_corridor_waypoints(
                    origin=origin,
                    path_wgs84=path,
                    alt_agl=float(params.get("alt_agl", 35.0)),
                    width_m=float(params.get("width_m", 0.0)),
                    speed_mps=float(params.get("speed_mps", 6.0)),
                    gimbal_pitch_deg=float(params.get("gimbal_pitch_deg", -60.0)),
                )
                mission_name = str(params.get("name", "Corridor Inspection"))
            else:
                raise HTTPException(
                    status_code=400,
                    detail=f"Unsupported primitive_type: {request.primitive_type}",
                )
        except (ValueError, ValidationError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        mission = MissionPlan(
            mission_id=f"mission-{uuid4().hex[:8]}",
            name=mission_name,
            origin=origin,
            poi=poi,
            waypoints=waypoints,
            no_fly_zones=request.no_fly_zones,
        )
        return validate_and_finalize_mission(mission, auto_reroute_nfz=True)

    @app_instance.post("/api/v1/plan/chat", response_model=PlanChatResponse)
    async def plan_chat(request: PlanChatRequest) -> PlanChatResponse:
        polygon_dicts = [{"lat": p.lat, "lon": p.lon} for p in request.polygon_wgs84]
        try:
            result = run_planner_graph(
                prompt=request.prompt,
                origin=request.origin,
                poi=request.poi,
                polygon_wgs84=polygon_dicts,
                no_fly_zones=request.no_fly_zones,
                current_mission=request.current_mission,
            )
        except (ValueError, ValidationError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        mission = result["mission"]
        if mission is None:
            raise HTTPException(status_code=500, detail="Planner graph failed to produce a mission")
        return PlanChatResponse(
            assistant_reply=result["assistant_reply"],
            mission=mission,
            used_tools=result["used_tools"],
            mode=result["mode"],
        )

    @app_instance.post("/api/v1/plan/validate", response_model=MissionPlan)
    async def plan_validate(mission: MissionPlan) -> MissionPlan:
        return validate_and_finalize_mission(mission, auto_reroute_nfz=False)

    @app_instance.post("/api/v1/mission/execute")
    async def mission_execute(request: MissionExecuteRequest) -> dict[str, Any]:
        if not request.stats.is_safe and not request.force:
            raise HTTPException(
                status_code=400,
                detail=(
                    "Mission is marked unsafe. Resolve validation warnings or pass force=true."
                ),
            )

        client = _get_ros_client()
        if not client.connected:
            raise HTTPException(
                status_code=503,
                detail="ROS 2 rosbridge is not connected.",
            )

        mission_plan = MissionPlan.model_validate(request.model_dump(exclude={"force"}))
        ok = await client.send_mission_command("LOAD_AND_START", mission_plan)
        if not ok:
            raise HTTPException(
                status_code=503,
                detail="Failed to transmit mission to ROS 2 rosbridge.",
            )

        return {
            "status": "accepted",
            "command": "LOAD_AND_START",
            "mission_id": mission_plan.mission_id,
        }

    @app_instance.post("/api/v1/mission/command")
    async def mission_command(request: MissionCommandRequest) -> dict[str, Any]:
        client = _get_ros_client()
        if not client.connected:
            raise HTTPException(
                status_code=503,
                detail="ROS 2 rosbridge is not connected.",
            )

        ok = await client.send_mission_command(request.command, None)
        if not ok:
            raise HTTPException(
                status_code=503,
                detail=f"Failed to transmit command {request.command} to ROS 2 rosbridge.",
            )

        return {
            "status": "accepted",
            "command": request.command,
        }

    @app_instance.websocket("/ws/telemetry")
    async def ws_telemetry(websocket: WebSocket) -> None:
        await websocket.accept()
        client = _get_ros_client()
        queue = client.subscribe()
        try:
            while True:
                frame = await queue.get()
                await websocket.send_json(frame.model_dump())
        except WebSocketDisconnect:
            pass
        finally:
            client.unsubscribe(queue)

    return app_instance


app = create_app()
