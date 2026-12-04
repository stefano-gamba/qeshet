"""Deterministic Corridor inspection trajectory generator."""

from __future__ import annotations

import math
from collections.abc import Sequence
from typing import Any

from shapely.geometry import LineString, MultiLineString

from src.geo.coordinates import enu_to_wgs84, heading_deg_between, wgs84_to_enu
from src.models.schemas import (
    EnuPoint3D,
    GeoPoint3D,
    LatLonPoint,
    MissionWaypoint,
    ReferenceOrigin,
)


def _extract_lat_lon(point: LatLonPoint | GeoPoint3D | dict[str, Any]) -> tuple[float, float]:
    if isinstance(point, (LatLonPoint, GeoPoint3D)):
        return point.lat, point.lon
    return float(point["lat"]), float(point["lon"])


def _extract_line_coords(geom: Any) -> list[tuple[float, float]]:
    if geom.is_empty:
        return []
    if isinstance(geom, LineString):
        return [(float(x), float(y)) for x, y in geom.coords]
    if isinstance(geom, MultiLineString):
        coords: list[tuple[float, float]] = []
        for part in geom.geoms:
            coords.extend((float(x), float(y)) for x, y in part.coords)
        return coords
    return []


def _orient_coords(
    coords: list[tuple[float, float]],
    preferred_start: tuple[float, float],
) -> list[tuple[float, float]]:
    if len(coords) < 2:
        return coords
    d_first = math.hypot(coords[0][0] - preferred_start[0], coords[0][1] - preferred_start[1])
    d_last = math.hypot(coords[-1][0] - preferred_start[0], coords[-1][1] - preferred_start[1])
    if d_last < d_first:
        return list(reversed(coords))
    return coords


def generate_corridor_waypoints(
    origin: ReferenceOrigin,
    path_wgs84: Sequence[LatLonPoint | GeoPoint3D | dict[str, Any]],
    alt_agl: float = 35.0,
    width_m: float = 0.0,
    speed_mps: float = 6.0,
    gimbal_pitch_deg: float = -60.0,
) -> list[MissionWaypoint]:
    """Generate a single-pass or dual-pass parallel corridor trajectory.

    If ``width_m > 0``, generates two parallel passes at ``±width_m / 2`` using
    ``LineString.parallel_offset`` in the metric ENU plane.
    """
    if len(path_wgs84) < 2:
        raise ValueError("path_wgs84 must contain at least 2 points")
    if width_m < 0.0:
        raise ValueError("width_m must be non-negative")
    if alt_agl < 0.0:
        raise ValueError("alt_agl must be non-negative")

    center_coords: list[tuple[float, float]] = []
    for p in path_wgs84:
        lat, lon = _extract_lat_lon(p)
        enu = wgs84_to_enu(GeoPoint3D(lat=lat, lon=lon, alt_agl=alt_agl), origin)
        center_coords.append((enu.x, enu.y))

    center_line = LineString(center_coords)
    if width_m <= 0.0:
        ordered_xy = center_coords
    else:
        half_w = width_m / 2.0
        left_geom = center_line.parallel_offset(half_w, side="left", join_style=2)
        right_geom = center_line.parallel_offset(half_w, side="right", join_style=2)

        left_coords = _orient_coords(_extract_line_coords(left_geom), center_coords[0])
        right_coords = _orient_coords(_extract_line_coords(right_geom), center_coords[-1])
        ordered_xy = left_coords + right_coords

    enu_points = [EnuPoint3D(x=x, y=y, z=alt_agl) for x, y in ordered_xy]

    waypoints: list[MissionWaypoint] = []
    for i, enu in enumerate(enu_points):
        wgs84 = enu_to_wgs84(enu, origin)
        if i + 1 < len(enu_points):
            heading = heading_deg_between(enu, enu_points[i + 1])
        elif i > 0:
            heading = heading_deg_between(enu_points[i - 1], enu)
        else:
            heading = 0.0

        waypoints.append(
            MissionWaypoint(
                id=f"corridor-wp-{i}",
                index=i,
                wgs84=wgs84,
                enu=enu,
                speed_mps=speed_mps,
                heading_mode="auto_course",
                fixed_heading_deg=heading,
                gimbal_pitch_deg=gimbal_pitch_deg,
                action="fly_through",
                hover_sec=0.0,
                acceptance_radius_m=1.5,
            )
        )

    return waypoints
