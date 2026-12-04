"""Deterministic mission safety validator, statistics calculator, and NFZ auto-rerouter."""

from __future__ import annotations

import math

from src.geo.coordinates import enu_to_wgs84, heading_deg_between, wgs84_to_enu
from src.models.schemas import (
    EnuPoint3D,
    MissionPlan,
    MissionStats,
    MissionWaypoint,
)
from src.planners.pathfinder_3d import find_safe_path_3d, segment_intersects_nfz


def _dist_3d(a: EnuPoint3D, b: EnuPoint3D) -> float:
    return math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2 + (b.z - a.z) ** 2)


def validate_and_finalize_mission(
    mission: MissionPlan,
    auto_reroute_nfz: bool = False,
    max_allowed_alt_agl: float = 120.0,
) -> MissionPlan:
    """Realign coordinates/indices, optionally reroute around NFZs, and compute MissionStats."""
    origin = mission.origin

    # 1. Realign ENU from WGS84 for all input waypoints
    aligned_waypoints: list[MissionWaypoint] = []
    for idx, wp in enumerate(mission.waypoints):
        enu = wgs84_to_enu(wp.wgs84, origin)
        aligned_waypoints.append(
            wp.model_copy(
                update={
                    "index": idx,
                    "enu": enu,
                }
            )
        )

    # 2. Optional 3D A* auto-rerouting around No-Fly Zones
    if auto_reroute_nfz and len(aligned_waypoints) >= 2 and mission.no_fly_zones:
        rerouted: list[MissionWaypoint] = [aligned_waypoints[0]]
        for seg_idx in range(len(aligned_waypoints) - 1):
            wp_a = aligned_waypoints[seg_idx]
            wp_b = aligned_waypoints[seg_idx + 1]
            hits = segment_intersects_nfz(
                wp_a.enu,
                wp_b.enu,
                mission.no_fly_zones,
                origin,
                safety_margin_m=4.0,
            )
            if hits:
                safe_path = find_safe_path_3d(
                    wp_a.enu,
                    wp_b.enu,
                    mission.no_fly_zones,
                    origin,
                    resolution_m=5.0,
                    safety_margin_m=5.0,
                )
                for mid_idx, mid_enu in enumerate(safe_path[1:-1]):
                    mid_wgs84 = enu_to_wgs84(mid_enu, origin)
                    rerouted.append(
                        MissionWaypoint(
                            id=f"reroute-{seg_idx}-{mid_idx}",
                            index=0,
                            wgs84=mid_wgs84,
                            enu=mid_enu,
                            speed_mps=wp_a.speed_mps,
                            heading_mode="auto_course",
                            fixed_heading_deg=0.0,
                            gimbal_pitch_deg=wp_a.gimbal_pitch_deg,
                            action="fly_through",
                            hover_sec=0.0,
                            acceptance_radius_m=wp_a.acceptance_radius_m,
                        )
                    )
            rerouted.append(wp_b)
        aligned_waypoints = rerouted

    # 3. Re-index 0..N-1 and compute auto_course headings
    final_waypoints: list[MissionWaypoint] = []
    for idx, wp in enumerate(aligned_waypoints):
        heading = wp.fixed_heading_deg
        if wp.heading_mode == "auto_course":
            if idx + 1 < len(aligned_waypoints):
                heading = heading_deg_between(wp.enu, aligned_waypoints[idx + 1].enu)
            elif idx > 0:
                heading = heading_deg_between(aligned_waypoints[idx - 1].enu, wp.enu)
        final_waypoints.append(
            wp.model_copy(
                update={
                    "index": idx,
                    "fixed_heading_deg": heading,
                }
            )
        )

    # 4. Compute flight metrics
    total_distance_m = 0.0
    estimated_duration_sec = 0.0
    for idx, wp in enumerate(final_waypoints):
        estimated_duration_sec += wp.hover_sec
        if idx + 1 < len(final_waypoints):
            nxt = final_waypoints[idx + 1]
            seg_dist = _dist_3d(wp.enu, nxt.enu)
            total_distance_m += seg_dist
            estimated_duration_sec += seg_dist / max(0.5, nxt.speed_mps)

    estimated_battery_pct = min(
        100.0,
        estimated_duration_sec * 0.05 + total_distance_m * 0.015,
    )
    max_alt_agl = max((wp.wgs84.alt_agl for wp in final_waypoints), default=0.0)

    # 5. Safety validation & warnings
    validation_warnings: list[str] = []
    collision_warnings: list[str] = []

    if len(final_waypoints) < 1:
        validation_warnings.append("Mission contains fewer than 1 waypoint.")
    elif len(final_waypoints) == 1 and mission.no_fly_zones:
        hits = segment_intersects_nfz(
            final_waypoints[0].enu,
            final_waypoints[0].enu,
            mission.no_fly_zones,
            origin,
            safety_margin_m=4.0,
        )
        for nfz_id in hits:
            msg = f"Waypoint 0 violates No-Fly Zone '{nfz_id}'."
            collision_warnings.append(msg)
            validation_warnings.append(msg)
    elif mission.no_fly_zones:
        for idx in range(len(final_waypoints) - 1):
            hits = segment_intersects_nfz(
                final_waypoints[idx].enu,
                final_waypoints[idx + 1].enu,
                mission.no_fly_zones,
                origin,
                safety_margin_m=4.0,
            )
            for nfz_id in hits:
                msg = (
                    f"Segment {idx}->{idx + 1} intersects No-Fly Zone '{nfz_id}'."
                )
                collision_warnings.append(msg)
                validation_warnings.append(msg)

    if max_alt_agl > max_allowed_alt_agl:
        validation_warnings.append(
            f"Max altitude {max_alt_agl:.1f}m exceeds limit {max_allowed_alt_agl:.1f}m AGL."
        )

    if estimated_battery_pct > 80.0:
        validation_warnings.append(
            f"Estimated battery usage {estimated_battery_pct:.1f}% exceeds 80% warning threshold."
        )

    is_safe = (
        len(final_waypoints) >= 1
        and len(collision_warnings) == 0
        and max_alt_agl <= max_allowed_alt_agl
        and estimated_battery_pct <= 85.0
    )

    stats = MissionStats(
        total_distance_m=round(total_distance_m, 3),
        estimated_duration_sec=round(estimated_duration_sec, 3),
        estimated_battery_pct=round(estimated_battery_pct, 3),
        max_alt_agl=round(max_alt_agl, 3),
        is_safe=is_safe,
        validation_warnings=validation_warnings,
    )

    return mission.model_copy(
        update={
            "waypoints": final_waypoints,
            "stats": stats,
        }
    )
