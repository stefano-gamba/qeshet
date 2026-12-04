"""Deterministic Boustrophedon Grid Survey trajectory generator.

Scientific grounding:
    H. Choset (2000), "Coverage of Known Spaces: The Boustrophedon Cellular
    Decomposition", Autonomous Robots, 9(3), 247-253.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from shapely import affinity
from shapely.geometry import GeometryCollection, LineString, MultiLineString, Point, Polygon

from src.geo.coordinates import enu_to_wgs84, heading_deg_between, wgs84_to_enu
from src.models.schemas import (
    EnuPoint3D,
    GeoPoint3D,
    LatLonPoint,
    MissionWaypoint,
    ReferenceOrigin,
)


def _extract_lat_lon(vertex: LatLonPoint | GeoPoint3D | dict[str, Any]) -> tuple[float, float]:
    if isinstance(vertex, (LatLonPoint, GeoPoint3D)):
        return vertex.lat, vertex.lon
    return float(vertex["lat"]), float(vertex["lon"])


def _extract_segments(geom: Any) -> list[tuple[tuple[float, float], tuple[float, float]]]:
    segments: list[tuple[tuple[float, float], tuple[float, float]]] = []
    if geom.is_empty:
        return segments
    if isinstance(geom, LineString):
        coords = list(geom.coords)
        if len(coords) >= 2:
            p0 = (float(coords[0][0]), float(coords[0][1]))
            p1 = (float(coords[-1][0]), float(coords[-1][1]))
            if p0[0] <= p1[0]:
                segments.append((p0, p1))
            else:
                segments.append((p1, p0))
    elif isinstance(geom, (MultiLineString, GeometryCollection)):
        for sub in geom.geoms:
            segments.extend(_extract_segments(sub))
    return segments


def generate_grid_waypoints(
    origin: ReferenceOrigin,
    polygon_wgs84: Sequence[LatLonPoint | GeoPoint3D | dict[str, Any]],
    alt_agl: float = 40.0,
    spacing_m: float = 15.0,
    angle_deg: float = 0.0,
    speed_mps: float = 5.0,
    gimbal_pitch_deg: float = -90.0,
) -> list[MissionWaypoint]:
    """Generate a Boustrophedon (lawnmower) coverage grid over a WGS84 polygon.

    All geometric operations (rotation, slicing, intersection) are performed in
    the local metric ENU plane to avoid degree-space distortion.
    """
    if len(polygon_wgs84) < 3:
        raise ValueError("polygon_wgs84 must contain at least 3 vertices")
    if spacing_m < 3.0:
        raise ValueError("spacing_m must be at least 3.0 meters")
    if alt_agl < 0.0:
        raise ValueError("alt_agl must be non-negative")

    enu_vertices: list[tuple[float, float]] = []
    for v in polygon_wgs84:
        lat, lon = _extract_lat_lon(v)
        enu = wgs84_to_enu(GeoPoint3D(lat=lat, lon=lon, alt_agl=alt_agl), origin)
        enu_vertices.append((enu.x, enu.y))

    poly = Polygon(enu_vertices)
    if not poly.is_valid:
        poly = poly.buffer(0)
    if poly.is_empty or poly.area <= 0.0:
        raise ValueError("polygon_wgs84 defines a degenerate or empty polygon")

    centroid = poly.centroid
    rotated_poly = affinity.rotate(poly, -angle_deg, origin=centroid)
    min_x, min_y, max_x, max_y = rotated_poly.bounds

    y_values: list[float] = []
    span_y = max_y - min_y
    if span_y <= spacing_m:
        y_values.append(0.5 * (min_y + max_y))
    else:
        y_cur = min_y + 0.5 * spacing_m
        while y_cur < max_y - 1e-6:
            y_values.append(y_cur)
            y_cur += spacing_m
        if not y_values:
            y_values.append(0.5 * (min_y + max_y))

    enu_points: list[EnuPoint3D] = []
    pad_x = max(10.0, (max_x - min_x) * 0.1)

    for row_idx, y_val in enumerate(y_values):
        scan_line = LineString([(min_x - pad_x, y_val), (max_x + pad_x, y_val)])
        inter = rotated_poly.intersection(scan_line)
        segments = _extract_segments(inter)
        if not segments:
            continue

        segments.sort(key=lambda seg: seg[0][0])
        if row_idx % 2 == 1:
            segments.reverse()

        for seg_start, seg_end in segments:
            ordered = (seg_start, seg_end) if row_idx % 2 == 0 else (seg_end, seg_start)
            for rx, ry in ordered:
                pt_rot_back = affinity.rotate(Point(rx, ry), angle_deg, origin=centroid)
                enu_points.append(EnuPoint3D(x=float(pt_rot_back.x), y=float(pt_rot_back.y), z=alt_agl))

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
                id=f"grid-wp-{i}",
                index=i,
                wgs84=wgs84,
                enu=enu,
                speed_mps=speed_mps,
                heading_mode="auto_course",
                fixed_heading_deg=heading,
                gimbal_pitch_deg=gimbal_pitch_deg,
                action="take_photo",
                hover_sec=0.0,
                acceptance_radius_m=1.5,
            )
        )

    return waypoints
