"""LangGraph Dual-Mode Cognitive Mission Planner for Qeshet.

Scientific grounding:
    R. Royce et al. (2024), "ROSA: Robot Operating System Agent", NASA JPL
    (arXiv:2410.06472) — strict separation between natural-language reasoning
    and deterministic, safety-verified robotic geometric primitives.
"""

from __future__ import annotations

import logging
import math
import os
import re
from typing import Any, Optional, TypedDict
from uuid import uuid4

from langgraph.graph import END, START, StateGraph

from src.geo.coordinates import enu_to_wgs84
from src.models.schemas import (
    EnuPoint3D,
    GeoPoint3D,
    LlmMode,
    MissionPlan,
    MissionWaypoint,
    NoFlyZone,
    ReferenceOrigin,
)
from src.planners.corridor import generate_corridor_waypoints
from src.planners.grid import generate_grid_waypoints
from src.planners.orbit import generate_orbit_waypoints
from src.planners.validator import validate_and_finalize_mission

logger = logging.getLogger(__name__)

VALID_LLM_PROVIDERS: set[str] = {"deterministic", "gemini", "openai", "ollama"}


def get_configured_llm_mode() -> LlmMode:
    """Return the active LLM mode from the environment, defaulting to deterministic."""
    raw = os.getenv("LLM_PROVIDER", "deterministic").strip().lower()
    if raw in VALID_LLM_PROVIDERS:
        return raw  # type: ignore[return-value]
    return "deterministic"


class PlannerGraphState(TypedDict):
    prompt: str
    origin: ReferenceOrigin
    poi: Optional[GeoPoint3D]
    polygon_wgs84: list[dict[str, float]]
    no_fly_zones: list[NoFlyZone]
    current_mission: Optional[MissionPlan]
    selected_tool: str
    tool_args: dict[str, Any]
    mission: Optional[MissionPlan]
    used_tools: list[str]
    assistant_reply: str
    mode: str


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _extract_number(text: str, patterns: list[str]) -> Optional[float]:
    for pattern in patterns:
        match = re.search(pattern, text, flags=re.IGNORECASE)
        if match:
            raw = match.group(1).replace(",", ".")
            try:
                return float(raw)
            except ValueError:
                continue
    return None


def _parse_intent_deterministic(
    prompt: str,
    polygon_wgs84: list[dict[str, float]],
    current_mission: Optional[MissionPlan],
) -> tuple[str, dict[str, Any]]:
    """Deterministic IT/EN intent router and numeric parameter extractor."""
    text = prompt.strip()
    lower = text.lower()

    alt_agl = _extract_number(
        lower,
        [
            r"(?:quota|altitudine|altezza|altitude|alt)\s*(?:di|=|:|a)?\s*(\d+(?:[.,]\d+)?)",
            r"\ba\s*(\d+(?:[.,]\d+)?)\s*m\s*(?:di\s*)?(?:quota|altezza|alt)",
        ],
    )
    end_alt_agl = _extract_number(
        lower,
        [
            r"(?:fino\s+a|up\s+to|to\s+alt(?:itude)?|end[_\s]?alt)\s*(?:quota\s*)?(\d+(?:[.,]\d+)?)",
        ],
    )
    radius_m = _extract_number(
        lower,
        [
            r"(?:raggio|radius)\s*(?:di|=|:|a)?\s*(\d+(?:[.,]\d+)?)",
        ],
    )
    speed_mps = _extract_number(
        lower,
        [
            r"(?:velocit[aà]|speed)\s*(?:di|=|:|a)?\s*(\d+(?:[.,]\d+)?)",
        ],
    )
    spacing_m = _extract_number(
        lower,
        [
            r"(?:passo|step|spacing|interlinea)\s*(?:di|=|:|a)?\s*(\d+(?:[.,]\d+)?)",
        ],
    )
    angle_deg = _extract_number(
        lower,
        [
            r"(?:angolo|angle|orientamento)\s*(?:di|=|:|a)?\s*(-?\d+(?:[.,]\d+)?)",
        ],
    )
    width_m = _extract_number(
        lower,
        [
            r"(?:larghezza|width|ampiezza)\s*(?:di|=|:|a)?\s*(\d+(?:[.,]\d+)?)",
        ],
    )
    num_waypoints = _extract_number(
        lower,
        [
            r"(\d+)\s*(?:waypoint|wp|punti|points)",
            r"(?:waypoint|punti|points)\s*(?:=|:)?\s*(\d+)",
        ],
    )

    is_orbit = bool(re.search(r"orbit|orbita|cerchio|ispezion|spiral|elic", lower))
    is_grid = bool(re.search(r"grid|griglia|fotogrammetr|area|poligono|survey|serpentina", lower))
    is_corridor = bool(re.search(r"corridor|corridoio|linea|strada|fiume", lower))
    is_modify_cue = bool(
        re.search(
            r"modifica|cambia|alza|abbassa|aumenta|riduci|imposta|aggiorna|change|set|update|quota|velocit[aà]|speed|alt",
            lower,
        )
    )

    if current_mission is not None and not (is_orbit or is_grid or is_corridor) and is_modify_cue:
        args: dict[str, Any] = {}
        if alt_agl is not None:
            args["alt_agl"] = _clamp(alt_agl, 5.0, 120.0)
        if speed_mps is not None:
            args["speed_mps"] = _clamp(speed_mps, 0.5, 20.0)
        return "modify_mission", args

    if is_grid:
        args = {}
        if alt_agl is not None:
            args["alt_agl"] = _clamp(alt_agl, 5.0, 120.0)
        if spacing_m is not None:
            args["spacing_m"] = max(2.0, spacing_m)
        if angle_deg is not None:
            args["angle_deg"] = angle_deg
        if speed_mps is not None:
            args["speed_mps"] = _clamp(speed_mps, 0.5, 20.0)
        return "generate_grid", args

    if is_corridor:
        args = {}
        if alt_agl is not None:
            args["alt_agl"] = _clamp(alt_agl, 5.0, 120.0)
        if width_m is not None:
            args["width_m"] = max(0.0, width_m)
        if speed_mps is not None:
            args["speed_mps"] = _clamp(speed_mps, 0.5, 20.0)
        return "generate_corridor", args

    if is_orbit:
        args = {}
        if radius_m is not None:
            args["radius_m"] = max(5.0, radius_m)
        if alt_agl is not None:
            args["alt_agl"] = _clamp(alt_agl, 5.0, 120.0)
        if end_alt_agl is not None:
            args["end_alt_agl"] = _clamp(end_alt_agl, 5.0, 120.0)
        elif re.search(r"spiral|elic", lower):
            base_alt = args.get("alt_agl", 25.0)
            args["end_alt_agl"] = _clamp(base_alt + 25.0, 5.0, 120.0)
        if num_waypoints is not None:
            args["num_waypoints"] = max(6, int(num_waypoints))
        if speed_mps is not None:
            args["speed_mps"] = _clamp(speed_mps, 0.5, 20.0)
        return "generate_orbit", args

    # Default fallback if no explicit keyword matched
    if len(polygon_wgs84) >= 3:
        args = {}
        if alt_agl is not None:
            args["alt_agl"] = _clamp(alt_agl, 5.0, 120.0)
        if spacing_m is not None:
            args["spacing_m"] = max(2.0, spacing_m)
        if speed_mps is not None:
            args["speed_mps"] = _clamp(speed_mps, 0.5, 20.0)
        return "generate_grid", args

    args = {}
    if radius_m is not None:
        args["radius_m"] = max(5.0, radius_m)
    if alt_agl is not None:
        args["alt_agl"] = _clamp(alt_agl, 5.0, 120.0)
    if speed_mps is not None:
        args["speed_mps"] = _clamp(speed_mps, 0.5, 20.0)
    return "generate_orbit", args


def _build_llm_client(provider: str) -> Any:
    """Lazy-import factory for optional external LLM providers."""
    if provider == "gemini":
        api_key = os.getenv("GOOGLE_API_KEY") or os.getenv("GEMINI_API_KEY")
        if not api_key:
            raise RuntimeError("Missing GOOGLE_API_KEY / GEMINI_API_KEY")
        from langchain_google_genai import ChatGoogleGenerativeAI  # type: ignore[import-not-found]

        return ChatGoogleGenerativeAI(
            model=os.getenv("GEMINI_MODEL", "gemini-2.0-flash"),
            google_api_key=api_key,
            temperature=0.0,
        )

    if provider == "openai":
        api_key = os.getenv("OPENAI_API_KEY")
        if not api_key:
            raise RuntimeError("Missing OPENAI_API_KEY")
        from langchain_openai import ChatOpenAI  # type: ignore[import-not-found]

        return ChatOpenAI(
            model=os.getenv("OPENAI_MODEL", "gpt-4o-mini"),
            api_key=api_key,
            temperature=0.0,
        )

    if provider == "ollama":
        from langchain_ollama import ChatOllama  # type: ignore[import-not-found]

        return ChatOllama(
            model=os.getenv("OLLAMA_MODEL", "llama3.1"),
            base_url=os.getenv("OLLAMA_BASE_URL", "http://localhost:11434"),
            temperature=0.0,
        )

    raise ValueError(f"Unsupported LLM provider: {provider}")


def _route_with_llm(provider: str, prompt: str, has_current_mission: bool) -> tuple[str, dict[str, Any]]:
    """Use tool-calling LLM to select one of the deterministic geometric primitives."""
    from langchain_core.messages import HumanMessage, SystemMessage
    from langchain_core.tools import tool

    @tool
    def generate_orbit(
        radius_m: float = 25.0,
        alt_agl: float = 35.0,
        end_alt_agl: Optional[float] = None,
        num_waypoints: int = 12,
        speed_mps: float = 4.0,
        clockwise: bool = True,
    ) -> str:
        """Generate a 3D circular or helical orbit around the active POI."""
        return "generate_orbit"

    @tool
    def generate_grid(
        alt_agl: float = 40.0,
        spacing_m: float = 15.0,
        angle_deg: float = 0.0,
        speed_mps: float = 5.0,
    ) -> str:
        """Generate a Boustrophedon photogrammetry coverage grid over the polygon."""
        return "generate_grid"

    @tool
    def generate_corridor(
        alt_agl: float = 35.0,
        width_m: float = 0.0,
        speed_mps: float = 6.0,
    ) -> str:
        """Generate a linear corridor inspection mission."""
        return "generate_corridor"

    @tool
    def modify_mission(
        alt_agl: Optional[float] = None,
        speed_mps: Optional[float] = None,
    ) -> str:
        """Modify altitude or speed of the existing mission."""
        return "modify_mission"

    tools: list[Any] = [generate_orbit, generate_grid, generate_corridor]
    if has_current_mission:
        tools.append(modify_mission)

    llm = _build_llm_client(provider)
    bound_llm = llm.bind_tools(tools)

    system_msg = SystemMessage(
        content=(
            "You are Qeshet's UAV mission intent router. Never output raw coordinates. "
            "Always call exactly one geometric planning tool matching the user's request."
        )
    )
    response = bound_llm.invoke([system_msg, HumanMessage(content=prompt)])
    tool_calls = getattr(response, "tool_calls", None) or []
    if not tool_calls:
        raise RuntimeError("LLM returned no tool calls")

    first_call = tool_calls[0]
    name = str(first_call["name"])
    args = dict(first_call.get("args", {}))
    if name not in {"generate_orbit", "generate_grid", "generate_corridor", "modify_mission"}:
        raise RuntimeError(f"Unknown tool selected by LLM: {name}")
    return name, args


def _intent_router_node(state: PlannerGraphState) -> dict[str, Any]:
    provider = get_configured_llm_mode()
    if provider != "deterministic":
        try:
            selected_tool, tool_args = _route_with_llm(
                provider=provider,
                prompt=state["prompt"],
                has_current_mission=state["current_mission"] is not None,
            )
            return {
                "selected_tool": selected_tool,
                "tool_args": tool_args,
                "mode": provider,
            }
        except Exception as exc:
            logger.warning(
                "LLM provider '%s' unavailable or failed (%s); falling back to deterministic parser.",
                provider,
                exc,
            )

    selected_tool, tool_args = _parse_intent_deterministic(
        prompt=state["prompt"],
        polygon_wgs84=state["polygon_wgs84"],
        current_mission=state["current_mission"],
    )
    return {
        "selected_tool": selected_tool,
        "tool_args": tool_args,
        "mode": "deterministic",
    }


def _make_takeoff_waypoint(origin: ReferenceOrigin, alt_agl: float, speed_mps: float) -> MissionWaypoint:
    enu = EnuPoint3D(x=0.0, y=0.0, z=alt_agl)
    wgs84 = enu_to_wgs84(enu, origin)
    return MissionWaypoint(
        id="wp-takeoff",
        index=0,
        wgs84=wgs84,
        enu=enu,
        speed_mps=_clamp(speed_mps, 0.5, 20.0),
        heading_mode="auto_course",
        fixed_heading_deg=0.0,
        gimbal_pitch_deg=-45.0,
        action="fly_through",
        hover_sec=0.0,
        acceptance_radius_m=1.5,
    )


def _execute_planner_tool_node(state: PlannerGraphState) -> dict[str, Any]:
    origin = state["origin"]
    poi = state["poi"]
    polygon_wgs84 = state["polygon_wgs84"]
    no_fly_zones = state["no_fly_zones"]
    current_mission = state["current_mission"]
    selected_tool = state["selected_tool"]
    tool_args = dict(state["tool_args"])

    waypoints: list[MissionWaypoint] = []
    mission_name = "Qeshet Mission"
    mission_poi = poi

    if selected_tool == "generate_orbit":
        if mission_poi is None:
            default_poi = enu_to_wgs84(EnuPoint3D(x=0.0, y=40.0, z=0.0), origin)
            mission_poi = GeoPoint3D(lat=default_poi.lat, lon=default_poi.lon, alt_agl=0.0)
        waypoints = generate_orbit_waypoints(
            origin=origin,
            center_wgs84=mission_poi,
            radius_m=float(tool_args.get("radius_m", 25.0)),
            alt_agl=float(tool_args.get("alt_agl", 35.0)),
            end_alt_agl=(
                float(tool_args["end_alt_agl"])
                if tool_args.get("end_alt_agl") is not None
                else None
            ),
            num_waypoints=int(tool_args.get("num_waypoints", 12)),
            speed_mps=float(tool_args.get("speed_mps", 4.0)),
            clockwise=bool(tool_args.get("clockwise", True)),
        )
        mission_name = "Orbit Inspection"

    elif selected_tool == "generate_grid":
        poly = polygon_wgs84
        if len(poly) < 3:
            # Default 80m x 60m rectangle North-East of origin
            corners_enu = [
                EnuPoint3D(x=10.0, y=10.0, z=0.0),
                EnuPoint3D(x=90.0, y=10.0, z=0.0),
                EnuPoint3D(x=90.0, y=70.0, z=0.0),
                EnuPoint3D(x=10.0, y=70.0, z=0.0),
            ]
            poly = [
                {"lat": p.lat, "lon": p.lon}
                for p in (enu_to_wgs84(c, origin) for c in corners_enu)
            ]
        waypoints = generate_grid_waypoints(
            origin=origin,
            polygon_wgs84=poly,
            alt_agl=float(tool_args.get("alt_agl", 40.0)),
            spacing_m=float(tool_args.get("spacing_m", 15.0)),
            angle_deg=float(tool_args.get("angle_deg", 0.0)),
            speed_mps=float(tool_args.get("speed_mps", 5.0)),
        )
        mission_name = "Grid Photogrammetry Survey"

    elif selected_tool == "generate_corridor":
        if len(polygon_wgs84) >= 2:
            path_pts: list[Any] = list(polygon_wgs84)
        elif poi is not None:
            path_pts = [
                {"lat": origin.lat, "lon": origin.lon},
                {"lat": poi.lat, "lon": poi.lon},
            ]
        else:
            p0 = enu_to_wgs84(EnuPoint3D(x=0.0, y=10.0, z=0.0), origin)
            p1 = enu_to_wgs84(EnuPoint3D(x=0.0, y=110.0, z=0.0), origin)
            path_pts = [
                {"lat": p0.lat, "lon": p0.lon},
                {"lat": p1.lat, "lon": p1.lon},
            ]
        waypoints = generate_corridor_waypoints(
            origin=origin,
            path_wgs84=path_pts,
            alt_agl=float(tool_args.get("alt_agl", 35.0)),
            width_m=float(tool_args.get("width_m", 0.0)),
            speed_mps=float(tool_args.get("speed_mps", 6.0)),
        )
        mission_name = "Corridor Inspection"

    elif selected_tool == "modify_mission" and current_mission is not None:
        new_alt = tool_args.get("alt_agl")
        new_speed = tool_args.get("speed_mps")
        for wp in current_mission.waypoints:
            updated_wgs84 = wp.wgs84
            updated_enu = wp.enu
            if new_alt is not None:
                alt_val = _clamp(float(new_alt), 5.0, 120.0)
                updated_wgs84 = wp.wgs84.model_copy(update={"alt_agl": alt_val})
                updated_enu = wp.enu.model_copy(update={"z": alt_val})
            updated_speed = (
                _clamp(float(new_speed), 0.5, 20.0) if new_speed is not None else wp.speed_mps
            )
            waypoints.append(
                wp.model_copy(
                    update={
                        "wgs84": updated_wgs84,
                        "enu": updated_enu,
                        "speed_mps": updated_speed,
                    }
                )
            )
        mission_name = current_mission.name
        mission_poi = current_mission.poi if mission_poi is None else mission_poi

    else:
        raise ValueError(f"Unsupported selected_tool: {selected_tool}")

    # Always prepend a vertical takeoff waypoint at origin if the first waypoint
    # is further than 5m from origin, so NFZs along the transit are detected and avoided.
    if waypoints:
        first_wp = waypoints[0]
        dist_from_origin = math.hypot(first_wp.enu.x, first_wp.enu.y)
        if dist_from_origin > 5.0:
            takeoff_wp = _make_takeoff_waypoint(origin, first_wp.enu.z, first_wp.speed_mps)
            waypoints = [takeoff_wp, *waypoints]

    mission_id = (
        current_mission.mission_id
        if selected_tool == "modify_mission" and current_mission is not None
        else f"mission-{uuid4().hex[:8]}"
    )

    mission = MissionPlan(
        mission_id=mission_id,
        name=mission_name,
        origin=origin,
        poi=mission_poi,
        waypoints=waypoints,
        no_fly_zones=no_fly_zones,
    )

    return {
        "mission": mission,
        "used_tools": [selected_tool],
    }


def _validate_and_repair_node(state: PlannerGraphState) -> dict[str, Any]:
    mission = state["mission"]
    if mission is None:
        raise RuntimeError("No mission produced by execute_planner_tool")

    pre_count = len(mission.waypoints)
    finalized = validate_and_finalize_mission(mission, auto_reroute_nfz=True)

    used_tools = list(state["used_tools"])
    rerouted = len(finalized.waypoints) > pre_count
    if rerouted and "find_safe_path_3d" not in used_tools:
        used_tools.append("find_safe_path_3d")

    stats = finalized.stats
    nfz_note = (
        " Rotta deviata automaticamente in 3D attorno alle No-Fly Zone (A* 3D)."
        if rerouted
        else ""
    )
    safety_note = (
        " Missione sicura e pronta per l'esecuzione."
        if stats.is_safe
        else f" Attenzione: rilevati avvisi di sicurezza ({'; '.join(stats.validation_warnings)})."
    )

    reply = (
        f"Pianificata '{finalized.name}' con {len(finalized.waypoints)} waypoint "
        f"(distanza {stats.total_distance_m:.1f} m, durata stimata {stats.estimated_duration_sec:.0f} s, "
        f"batteria {stats.estimated_battery_pct:.1f}%, quota max {stats.max_alt_agl:.1f} m)."
        f"{nfz_note}{safety_note}"
    )

    return {
        "mission": finalized,
        "used_tools": used_tools,
        "assistant_reply": reply,
    }


def build_planner_graph() -> Any:
    """Compile the 3-node LangGraph mission planner."""
    builder: StateGraph[PlannerGraphState] = StateGraph(PlannerGraphState)
    builder.add_node("intent_router", _intent_router_node)
    builder.add_node("execute_planner_tool", _execute_planner_tool_node)
    builder.add_node("validate_and_repair", _validate_and_repair_node)

    builder.add_edge(START, "intent_router")
    builder.add_edge("intent_router", "execute_planner_tool")
    builder.add_edge("execute_planner_tool", "validate_and_repair")
    builder.add_edge("validate_and_repair", END)

    return builder.compile()


planner_graph = build_planner_graph()


def run_planner_graph(
    prompt: str,
    origin: ReferenceOrigin,
    poi: Optional[GeoPoint3D] = None,
    polygon_wgs84: Optional[list[dict[str, float]]] = None,
    no_fly_zones: Optional[list[NoFlyZone]] = None,
    current_mission: Optional[MissionPlan] = None,
) -> PlannerGraphState:
    """Invoke the compiled LangGraph mission planner and return its final state."""
    initial_state: PlannerGraphState = {
        "prompt": prompt,
        "origin": origin,
        "poi": poi,
        "polygon_wgs84": polygon_wgs84 or [],
        "no_fly_zones": no_fly_zones or [],
        "current_mission": current_mission,
        "selected_tool": "",
        "tool_args": {},
        "mission": None,
        "used_tools": [],
        "assistant_reply": "",
        "mode": "deterministic",
    }
    result: PlannerGraphState = planner_graph.invoke(initial_state)
    return result
