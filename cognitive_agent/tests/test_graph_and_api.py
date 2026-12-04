"""Unit and integration tests for Qeshet LangGraph Dual-Mode Planner & FastAPI backend."""

from __future__ import annotations

import math

import pytest
from fastapi.testclient import TestClient

from src.api_server import create_app
from src.geo.coordinates import enu_to_wgs84
from src.models.schemas import (
    EnuPoint3D,
    LatLonPoint,
    MissionPlan,
    NoFlyZone,
    PlanChatResponse,
    ReferenceOrigin,
    TelemetryFrame,
)
from src.ros_client import MockRosBridgeClient


def _make_nfz_box(
    origin: ReferenceOrigin,
    nfz_id: str,
    x_min: float,
    x_max: float,
    y_min: float,
    y_max: float,
    min_alt: float = 0.0,
    max_alt: float = 100.0,
) -> NoFlyZone:
    corners = [
        EnuPoint3D(x=x_min, y=y_min, z=0.0),
        EnuPoint3D(x=x_max, y=y_min, z=0.0),
        EnuPoint3D(x=x_max, y=y_max, z=0.0),
        EnuPoint3D(x=x_min, y=y_max, z=0.0),
    ]
    verts = [
        LatLonPoint(lat=p.lat, lon=p.lon)
        for p in (enu_to_wgs84(c, origin) for c in corners)
    ]
    return NoFlyZone(
        id=nfz_id,
        name=f"NFZ-{nfz_id}",
        vertices_wgs84=verts,
        min_alt_agl=min_alt,
        max_alt_agl=max_alt,
    )


def test_health_endpoint_returns_deterministic_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "deterministic")
    mock_ros = MockRosBridgeClient(connected=True)
    app = create_app(ros_client=mock_ros)

    with TestClient(app) as client:
        resp = client.get("/api/v1/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "ok"
        assert body["llm_mode"] == "deterministic"
        assert body["ros_connected"] is True


def test_plan_chat_orbit_with_transit_nfz_triggers_3d_reroute(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "deterministic")
    origin = ReferenceOrigin()
    poi_wgs84 = enu_to_wgs84(EnuPoint3D(x=0.0, y=100.0, z=10.0), origin)
    # Place NFZ squarely across the transit from origin (0, 0) to orbit entry (0, 130)
    transit_nfz = _make_nfz_box(
        origin,
        nfz_id="nfz-transit",
        x_min=-15.0,
        x_max=15.0,
        y_min=30.0,
        y_max=50.0,
        min_alt=0.0,
        max_alt=100.0,
    )

    mock_ros = MockRosBridgeClient(connected=True)
    app = create_app(ros_client=mock_ros)

    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/plan/chat",
            json={
                "prompt": "Pianifica un'orbita a quota 40m con raggio 30m",
                "origin": origin.model_dump(),
                "poi": poi_wgs84.model_dump(),
                "polygon_wgs84": [],
                "no_fly_zones": [transit_nfz.model_dump()],
                "current_mission": None,
            },
        )
        assert resp.status_code == 200
        parsed = PlanChatResponse.model_validate(resp.json())

        assert parsed.mode == "deterministic"
        assert "generate_orbit" in parsed.used_tools
        assert "find_safe_path_3d" in parsed.used_tools
        assert parsed.mission.stats.is_safe is True
        assert parsed.mission.stats.total_distance_m > 0.0

        # Orbit waypoints (those tagged with heading_mode == 'poi') must be at 40.0 m AGL
        orbit_wps = [wp for wp in parsed.mission.waypoints if wp.heading_mode == "poi"]
        assert len(orbit_wps) == 12
        for wp in orbit_wps:
            assert math.isclose(wp.wgs84.alt_agl, 40.0, abs_tol=1e-4)
            assert math.isclose(wp.enu.z, 40.0, abs_tol=1e-4)


def test_plan_primitive_grid_returns_valid_serpentine() -> None:
    origin = ReferenceOrigin()
    corners = [
        EnuPoint3D(x=0.0, y=0.0, z=0.0),
        EnuPoint3D(x=80.0, y=0.0, z=0.0),
        EnuPoint3D(x=80.0, y=60.0, z=0.0),
        EnuPoint3D(x=0.0, y=60.0, z=0.0),
    ]
    polygon = [
        {"lat": p.lat, "lon": p.lon}
        for p in (enu_to_wgs84(c, origin) for c in corners)
    ]

    mock_ros = MockRosBridgeClient(connected=True)
    app = create_app(ros_client=mock_ros)

    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/plan/primitive",
            json={
                "primitive_type": "grid",
                "origin": origin.model_dump(),
                "no_fly_zones": [],
                "params": {
                    "polygon_wgs84": polygon,
                    "alt_agl": 45.0,
                    "spacing_m": 15.0,
                    "angle_deg": 0.0,
                    "speed_mps": 5.0,
                },
            },
        )
        assert resp.status_code == 200
        mission = MissionPlan.model_validate(resp.json())
        assert mission.stats.is_safe is True
        assert len(mission.waypoints) >= 6
        assert all(math.isclose(wp.wgs84.alt_agl, 45.0, abs_tol=1e-4) for wp in mission.waypoints)


def test_plan_chat_modify_existing_mission(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "deterministic")
    origin = ReferenceOrigin()
    mock_ros = MockRosBridgeClient(connected=True)
    app = create_app(ros_client=mock_ros)

    with TestClient(app) as client:
        # First create an orbit
        first_resp = client.post(
            "/api/v1/plan/chat",
            json={
                "prompt": "Pianifica un'orbita a quota 30m con raggio 20m",
                "origin": origin.model_dump(),
            },
        )
        assert first_resp.status_code == 200
        initial_mission = PlanChatResponse.model_validate(first_resp.json()).mission

        # Then modify altitude and speed
        mod_resp = client.post(
            "/api/v1/plan/chat",
            json={
                "prompt": "Alza la quota a 55m e imposta velocità 7 m/s",
                "origin": origin.model_dump(),
                "current_mission": initial_mission.model_dump(),
            },
        )
        assert mod_resp.status_code == 200
        mod_parsed = PlanChatResponse.model_validate(mod_resp.json())
        assert "modify_mission" in mod_parsed.used_tools
        assert all(math.isclose(wp.wgs84.alt_agl, 55.0, abs_tol=1e-4) for wp in mod_parsed.mission.waypoints)
        assert all(math.isclose(wp.speed_mps, 7.0, abs_tol=1e-4) for wp in mod_parsed.mission.waypoints)


def test_mission_execute_rejects_unsafe_and_accepts_safe() -> None:
    origin = ReferenceOrigin()
    mock_ros = MockRosBridgeClient(connected=True)
    app = create_app(ros_client=mock_ros)

    with TestClient(app) as client:
        plan_resp = client.post(
            "/api/v1/plan/primitive",
            json={
                "primitive_type": "orbit",
                "origin": origin.model_dump(),
                "no_fly_zones": [],
                "params": {"radius_m": 25.0, "alt_agl": 35.0},
            },
        )
        assert plan_resp.status_code == 200
        safe_mission = MissionPlan.model_validate(plan_resp.json())

        # 1. Unsafe mission must be rejected with 400
        unsafe_payload = safe_mission.model_dump()
        unsafe_payload["stats"]["is_safe"] = False
        unsafe_payload["stats"]["validation_warnings"] = ["Simulated NFZ violation"]

        reject_resp = client.post("/api/v1/mission/execute", json=unsafe_payload)
        assert reject_resp.status_code == 400
        assert len(mock_ros.sent_commands) == 0

        # 2. Safe mission is accepted with 200 and forwarded to MockRosBridgeClient
        accept_resp = client.post("/api/v1/mission/execute", json=safe_mission.model_dump())
        assert accept_resp.status_code == 200
        assert accept_resp.json()["command"] == "LOAD_AND_START"
        assert len(mock_ros.sent_commands) == 1
        assert mock_ros.sent_commands[0]["command"] == "LOAD_AND_START"
        assert mock_ros.sent_commands[0]["mission"]["mission_id"] == safe_mission.mission_id

        # 3. Runtime command forwarding (PAUSE)
        cmd_resp = client.post("/api/v1/mission/command", json={"command": "PAUSE"})
        assert cmd_resp.status_code == 200
        assert len(mock_ros.sent_commands) == 2
        assert mock_ros.sent_commands[1]["command"] == "PAUSE"


def test_mission_execute_returns_503_when_ros_disconnected() -> None:
    origin = ReferenceOrigin()
    mock_ros = MockRosBridgeClient(connected=False)
    app = create_app(ros_client=mock_ros)

    with TestClient(app) as client:
        plan_resp = client.post(
            "/api/v1/plan/primitive",
            json={
                "primitive_type": "corridor",
                "origin": origin.model_dump(),
                "no_fly_zones": [],
                "params": {"alt_agl": 30.0},
            },
        )
        assert plan_resp.status_code == 200
        resp = client.post("/api/v1/mission/execute", json=plan_resp.json())
        assert resp.status_code == 503


def test_plan_validate_realigns_and_computes_stats() -> None:
    origin = ReferenceOrigin()
    mock_ros = MockRosBridgeClient(connected=True)
    app = create_app(ros_client=mock_ros)

    with TestClient(app) as client:
        plan_resp = client.post(
            "/api/v1/plan/primitive",
            json={
                "primitive_type": "orbit",
                "origin": origin.model_dump(),
                "params": {"radius_m": 20.0, "alt_agl": 30.0},
            },
        )
        payload = plan_resp.json()
        # Corrupt ENU of first waypoint; /plan/validate must realign from WGS84
        payload["waypoints"][0]["enu"] = {"x": 9999.0, "y": -9999.0, "z": 0.0}
        val_resp = client.post("/api/v1/plan/validate", json=payload)
        assert val_resp.status_code == 200
        validated = MissionPlan.model_validate(val_resp.json())
        assert abs(validated.waypoints[0].enu.x) < 100.0
        assert math.isclose(validated.waypoints[0].enu.z, 30.0, abs_tol=1e-4)


def test_websocket_telemetry_streams_valid_frame() -> None:
    mock_ros = MockRosBridgeClient(connected=True)
    app = create_app(ros_client=mock_ros)

    with TestClient(app) as client:
        with client.websocket_connect("/ws/telemetry") as ws:
            data = ws.receive_json()
            frame = TelemetryFrame.model_validate(data)
            assert frame.flight_state == "IDLE"
            assert frame.ros_connected is True
            assert 0.0 <= frame.battery_pct <= 100.0


def test_plan_chat_invalid_polar_poi_returns_400_not_500() -> None:
    mock_ros = MockRosBridgeClient(connected=True)
    app = create_app(ros_client=mock_ros)

    with TestClient(app, raise_server_exceptions=False) as client:
        resp = client.post(
            "/api/v1/plan/chat",
            json={
                "prompt": "Pianifica un'orbita",
                "origin": {"lat": 45.0766, "lon": 7.5750, "alt_msl": 290.0},
                "poi": {"lat": 90.0, "lon": 180.0, "alt_agl": 0.0},
                "polygon_wgs84": [],
                "no_fly_zones": [],
                "current_mission": None,
            },
        )
        assert resp.status_code == 400

