"""Exact WGS84 <-> ENU coordinate conversions and navigation angle helpers.

Formulas match docs/plan/00_ARCHITECTURE_AND_CONTRACTS.md Section 1.3 & 1.5
across C++ (drone_ros_ws), Python (cognitive_agent), and TypeScript (web_dashboard).
"""

from __future__ import annotations

import math

from src.models.schemas import EnuPoint3D, GeoPoint3D, ReferenceOrigin

EARTH_RADIUS_M: float = 6378137.0
DEG_TO_RAD: float = math.pi / 180.0
RAD_TO_DEG: float = 180.0 / math.pi


def wgs84_to_enu(point: GeoPoint3D, origin: ReferenceOrigin) -> EnuPoint3D:
    """Convert WGS84 (lat, lon, alt_agl) to local tangent plane ENU (x=East, y=North, z=Up)."""
    d_lat_rad = (point.lat - origin.lat) * DEG_TO_RAD
    d_lon_rad = (point.lon - origin.lon) * DEG_TO_RAD
    cos_lat0 = math.cos(origin.lat * DEG_TO_RAD)

    x = d_lon_rad * EARTH_RADIUS_M * cos_lat0
    y = d_lat_rad * EARTH_RADIUS_M
    z = point.alt_agl
    return EnuPoint3D(x=x, y=y, z=z)


def enu_to_wgs84(point: EnuPoint3D, origin: ReferenceOrigin) -> GeoPoint3D:
    """Convert local ENU (x=East, y=North, z=Up) to WGS84 (lat, lon, alt_agl)."""
    cos_lat0 = math.cos(origin.lat * DEG_TO_RAD)

    lat = origin.lat + (point.y / EARTH_RADIUS_M) * RAD_TO_DEG
    lon = origin.lon + (point.x / (EARTH_RADIUS_M * cos_lat0)) * RAD_TO_DEG
    alt_agl = max(0.0, point.z)
    return GeoPoint3D(lat=lat, lon=lon, alt_agl=alt_agl)


def heading_deg_between(src: EnuPoint3D, dst: EnuPoint3D) -> float:
    """Compute navigation heading in degrees [0, 360), where 0 = North (+Y), 90 = East (+X)."""
    dx = dst.x - src.x
    dy = dst.y - src.y
    if abs(dx) < 1e-12 and abs(dy) < 1e-12:
        return 0.0
    heading = math.fmod(math.atan2(dx, dy) * RAD_TO_DEG + 360.0, 360.0)
    if heading >= 360.0 or heading < 0.0:
        heading = 0.0
    return heading


def gimbal_pitch_to_target(src: EnuPoint3D, target: EnuPoint3D) -> float:
    """Compute gimbal pitch in degrees clamped to [-90.0, 15.0] (-90 = Nadir, 0 = Horizon)."""
    horiz_dist = math.hypot(target.x - src.x, target.y - src.y)
    dz = target.z - src.z
    if horiz_dist < 1e-9:
        pitch = -90.0 if dz <= 0.0 else 15.0
    else:
        pitch = math.atan2(dz, horiz_dist) * RAD_TO_DEG
    return max(-90.0, min(15.0, pitch))
