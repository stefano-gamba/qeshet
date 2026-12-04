"""Frozen Pydantic v2 data schemas for Qeshet (Single Source of Truth).

Matches docs/plan/00_ARCHITECTURE_AND_CONTRACTS.md Sections 2, 3, and 4.
"""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

HeadingMode = Literal["auto_course", "poi", "fixed"]
WaypointAction = Literal["fly_through", "hover", "take_photo"]
DroneFlightState = Literal["IDLE", "FLYING", "PAUSED", "RTL", "LANDED", "ABORTED"]
SimulationCommandType = Literal["LOAD_AND_START", "PAUSE", "RESUME", "ABORT", "RTL"]
RuntimeCommandType = Literal["PAUSE", "RESUME", "ABORT", "RTL"]
PrimitiveType = Literal["orbit", "grid", "corridor"]
LlmMode = Literal["deterministic", "gemini", "openai", "ollama"]


def _normalize_heading(value: float) -> float:
    norm = value % 360.0
    if norm >= 360.0 or norm < 0.0:
        norm = 0.0
    return norm


class ReferenceOrigin(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lat: float = Field(default=45.0766, ge=-90.0, le=90.0)
    lon: float = Field(default=7.5750, ge=-180.0, le=180.0)
    alt_msl: float = Field(default=290.0)


class LatLonPoint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)


class GeoPoint3D(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    alt_agl: float = Field(..., ge=0.0)


class EnuPoint3D(BaseModel):
    model_config = ConfigDict(extra="forbid")

    x: float
    y: float
    z: float


class MissionWaypoint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    index: int = Field(..., ge=0)
    wgs84: GeoPoint3D
    enu: EnuPoint3D
    speed_mps: float = Field(default=5.0, ge=0.5, le=20.0)
    heading_mode: HeadingMode = "auto_course"
    fixed_heading_deg: float = Field(default=0.0, ge=0.0, lt=360.0)
    gimbal_pitch_deg: float = Field(default=-45.0, ge=-90.0, le=15.0)
    action: WaypointAction = "fly_through"
    hover_sec: float = Field(default=0.0, ge=0.0)
    acceptance_radius_m: float = Field(default=1.5, gt=0.0)

    @field_validator("fixed_heading_deg", mode="before")
    @classmethod
    def _wrap_heading(cls, v: float) -> float:
        return _normalize_heading(float(v))


class NoFlyZone(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    name: str
    vertices_wgs84: list[LatLonPoint] = Field(..., min_length=3)
    min_alt_agl: float = Field(default=0.0, ge=0.0)
    max_alt_agl: float = Field(default=120.0, ge=0.0)


class MissionStats(BaseModel):
    model_config = ConfigDict(extra="forbid")

    total_distance_m: float = Field(default=0.0, ge=0.0)
    estimated_duration_sec: float = Field(default=0.0, ge=0.0)
    estimated_battery_pct: float = Field(default=0.0, ge=0.0, le=100.0)
    max_alt_agl: float = Field(default=0.0, ge=0.0)
    is_safe: bool = True
    validation_warnings: list[str] = Field(default_factory=list)


class MissionPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mission_id: str
    name: str
    origin: ReferenceOrigin = Field(default_factory=ReferenceOrigin)
    poi: Optional[GeoPoint3D] = None
    waypoints: list[MissionWaypoint] = Field(default_factory=list)
    no_fly_zones: list[NoFlyZone] = Field(default_factory=list)
    stats: MissionStats = Field(default_factory=MissionStats)


class TelemetryFrame(BaseModel):
    model_config = ConfigDict(extra="forbid")

    timestamp_sec: float
    flight_state: DroneFlightState
    mission_id: Optional[str] = None
    active_waypoint_index: int = -1
    total_waypoints: int = 0
    position_enu: EnuPoint3D
    position_wgs84: GeoPoint3D
    velocity_enu: EnuPoint3D
    ground_speed_mps: float = Field(default=0.0, ge=0.0)
    heading_deg: float = Field(default=0.0, ge=0.0, lt=360.0)
    gimbal_pitch_deg: float = Field(default=0.0, ge=-90.0, le=15.0)
    battery_pct: float = Field(default=100.0, ge=0.0, le=100.0)
    ros_connected: bool = False

    @field_validator("heading_deg", mode="before")
    @classmethod
    def _wrap_heading(cls, v: float) -> float:
        return _normalize_heading(float(v))


# --- REST & ROS Command DTOs (Contract Sections 3.2 & 4) ---


class HealthResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: str = "ok"
    llm_mode: LlmMode
    ros_connected: bool


class PlanPrimitiveRequest(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "example": {
                "primitive_type": "orbit",
                "origin": {"lat": 45.0766, "lon": 7.5750, "alt_msl": 290.0},
                "no_fly_zones": [],
                "params": {
                    "poi": {"lat": 45.0772, "lon": 7.5758, "alt_agl": 15.0},
                    "radius_m": 25.0,
                    "alt_agl": 35.0,
                    "num_waypoints": 12,
                    "speed_mps": 4.0,
                },
            }
        },
    )

    primitive_type: PrimitiveType
    origin: ReferenceOrigin = Field(default_factory=ReferenceOrigin)
    no_fly_zones: list[NoFlyZone] = Field(default_factory=list)
    params: dict[str, Any] = Field(default_factory=dict)


class PlanChatRequest(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "example": {
                "prompt": "Pianifica un'orbita elicoidale raggio 25m da quota 20m fino a 40m evitando le no-fly zones",
                "origin": {"lat": 45.0766, "lon": 7.5750, "alt_msl": 290.0},
                "poi": {"lat": 45.0774, "lon": 7.5750, "alt_agl": 15.0},
                "polygon_wgs84": [],
                "no_fly_zones": [
                    {
                        "id": "nfz-1",
                        "name": "Zona Interdetta Centrale",
                        "vertices_wgs84": [
                            {"lat": 45.07685, "lon": 7.57480},
                            {"lat": 45.07685, "lon": 7.57520},
                            {"lat": 45.07710, "lon": 7.57520},
                            {"lat": 45.07710, "lon": 7.57480},
                        ],
                        "min_alt_agl": 0.0,
                        "max_alt_agl": 60.0,
                    }
                ],
                "current_mission": None,
            }
        },
    )

    prompt: str
    origin: ReferenceOrigin = Field(default_factory=ReferenceOrigin)
    poi: Optional[GeoPoint3D] = None
    polygon_wgs84: list[LatLonPoint] = Field(default_factory=list)
    no_fly_zones: list[NoFlyZone] = Field(default_factory=list)
    current_mission: Optional[MissionPlan] = None


class PlanChatResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    assistant_reply: str
    mission: MissionPlan
    used_tools: list[str] = Field(default_factory=list)
    mode: str


class MissionExecuteRequest(MissionPlan):
    """Accepts a MissionPlan payload with an optional top-level `force` flag."""

    model_config = ConfigDict(extra="forbid")

    force: bool = False


class MissionCommandRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    command: RuntimeCommandType


class MissionCommandEnvelope(BaseModel):
    model_config = ConfigDict(extra="forbid")

    command: SimulationCommandType
    mission: Optional[MissionPlan] = None
