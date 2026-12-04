"""Deterministic 3D Orbit / Helical inspection trajectory generator."""

from __future__ import annotations

import math
from typing import Optional

from src.geo.coordinates import (
    enu_to_wgs84,
    gimbal_pitch_to_target,
    heading_deg_between,
    wgs84_to_enu,
)
from src.models.schemas import (
    EnuPoint3D,
    GeoPoint3D,
    MissionWaypoint,
    ReferenceOrigin,
)


def generate_orbit_waypoints(
    origin: ReferenceOrigin,
    center_wgs84: GeoPoint3D,
    radius_m: float = 25.0,
    alt_agl: float = 35.0,
    end_alt_agl: Optional[float] = None,
    num_waypoints: int = 12,
    speed_mps: float = 4.0,
    clockwise: bool = True,
) -> list[MissionWaypoint]:
    """Generate a circular or helical 3D orbit around a Point of Interest (POI).

    Each waypoint sets ``heading_mode = "poi"`` with ``fixed_heading_deg`` and
    ``gimbal_pitch_deg`` aimed directly at ``center_wgs84``.
    """
    if radius_m <= 0.0:
        raise ValueError("radius_m must be strictly positive")
    if num_waypoints < 6:
        raise ValueError("num_waypoints must be at least 6")
    if alt_agl < 0.0:
        raise ValueError("alt_agl must be non-negative")
    if end_alt_agl is not None and end_alt_agl < 0.0:
        raise ValueError("end_alt_agl must be non-negative")

    center_enu = wgs84_to_enu(center_wgs84, origin)
    target_end_alt = alt_agl if end_alt_agl is None else end_alt_agl

    waypoints: list[MissionWaypoint] = []
    direction = 1.0 if clockwise else -1.0

    for i in range(num_waypoints):
        theta = direction * (2.0 * math.pi * i / num_waypoints)
        frac = i / (num_waypoints - 1) if num_waypoints > 1 else 0.0
        z = alt_agl + (target_end_alt - alt_agl) * frac

        # theta = 0 starts North (+Y); clockwise rotates toward East (+X)
        enu = EnuPoint3D(
            x=center_enu.x + radius_m * math.sin(theta),
            y=center_enu.y + radius_m * math.cos(theta),
            z=z,
        )
        wgs84 = enu_to_wgs84(enu, origin)
        heading = heading_deg_between(enu, center_enu)
        gimbal_pitch = gimbal_pitch_to_target(enu, center_enu)

        waypoints.append(
            MissionWaypoint(
                id=f"orbit-wp-{i}",
                index=i,
                wgs84=wgs84,
                enu=enu,
                speed_mps=speed_mps,
                heading_mode="poi",
                fixed_heading_deg=heading,
                gimbal_pitch_deg=gimbal_pitch,
                action="fly_through",
                hover_sec=0.0,
                acceptance_radius_m=1.5,
            )
        )

    return waypoints
