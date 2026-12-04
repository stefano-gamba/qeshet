"""Mathematical & geometric unit test suite for Qeshet Phase 2.

Covers:
1. Mandatory WGS84 <-> ENU test vectors (Contract Section 1.4).
2. Orbit 3D & Helical waypoint generation.
3. Boustrophedon Grid Survey coverage inside target polygon.
4. Corridor single-pass and dual-pass generation.
5. 3D A* obstacle avoidance around and over No-Fly Zones + MissionValidator.
"""

from __future__ import annotations

import math

import pytest
from shapely.geometry import Point, Polygon

from src.geo.coordinates import (
    enu_to_wgs84,
    gimbal_pitch_to_target,
    heading_deg_between,
    wgs84_to_enu,
)
from src.models.schemas import (
    EnuPoint3D,
    GeoPoint3D,
    LatLonPoint,
    MissionPlan,
    MissionWaypoint,
    NoFlyZone,
    ReferenceOrigin,
)
from src.planners.corridor import generate_corridor_waypoints
from src.planners.grid import generate_grid_waypoints
from src.planners.orbit import generate_orbit_waypoints
from src.planners.pathfinder_3d import find_safe_path_3d, segment_intersects_nfz
from src.planners.validator import validate_and_finalize_mission

DEFAULT_ORIGIN = ReferenceOrigin(lat=45.0766, lon=7.5750, alt_msl=290.0)


# ---------------------------------------------------------------------------
# 1. Mandatory WGS84 <-> ENU Contract Vectors (Section 1.4)
# ---------------------------------------------------------------------------


def test_wgs84_enu_origin_vector() -> None:
    enu = EnuPoint3D(x=0.0, y=0.0, z=30.0)
    wgs = enu_to_wgs84(enu, DEFAULT_ORIGIN)
    assert math.isclose(wgs.lat, 45.0766000, abs_tol=1e-9)
    assert math.isclose(wgs.lon, 7.5750000, abs_tol=1e-9)
    assert math.isclose(wgs.alt_agl, 30.0, abs_tol=1e-9)

    back = wgs84_to_enu(wgs, DEFAULT_ORIGIN)
    assert math.isclose(back.x, 0.0, abs_tol=1e-9)
    assert math.isclose(back.y, 0.0, abs_tol=1e-9)
    assert math.isclose(back.z, 30.0, abs_tol=1e-9)


def test_wgs84_enu_100m_north_vector() -> None:
    enu = EnuPoint3D(x=0.0, y=100.0, z=45.0)
    wgs = enu_to_wgs84(enu, DEFAULT_ORIGIN)
    assert math.isclose(wgs.lat, 45.0774983, abs_tol=1e-6)
    assert math.isclose(wgs.lon, 7.5750000, abs_tol=1e-7)
    assert math.isclose(wgs.alt_agl, 45.0, abs_tol=1e-9)


def test_wgs84_enu_100m_east_50m_south_vector() -> None:
    enu = EnuPoint3D(x=100.0, y=-50.0, z=25.0)
    wgs = enu_to_wgs84(enu, DEFAULT_ORIGIN)
    assert math.isclose(wgs.lat, 45.0761508, abs_tol=1e-6)
    assert math.isclose(wgs.lon, 7.5762721, abs_tol=1e-6)
    assert math.isclose(wgs.alt_agl, 25.0, abs_tol=1e-9)


@pytest.mark.parametrize(
    "pt",
    [
        EnuPoint3D(x=0.0, y=0.0, z=0.0),
        EnuPoint3D(x=100.0, y=-50.0, z=25.0),
        EnuPoint3D(x=-420.5, y=310.25, z=88.5),
        EnuPoint3D(x=1250.0, y=980.0, z=110.0),
    ],
)
def test_wgs84_enu_round_trip(pt: EnuPoint3D) -> None:
    rt = wgs84_to_enu(enu_to_wgs84(pt, DEFAULT_ORIGIN), DEFAULT_ORIGIN)
    assert math.isclose(rt.x, pt.x, abs_tol=1e-4)
    assert math.isclose(rt.y, pt.y, abs_tol=1e-4)
    assert math.isclose(rt.z, pt.z, abs_tol=1e-4)


def test_heading_and_gimbal_helpers() -> None:
    src = EnuPoint3D(x=0.0, y=0.0, z=40.0)
    assert math.isclose(heading_deg_between(src, EnuPoint3D(x=0.0, y=10.0, z=40.0)), 0.0, abs_tol=1e-6)
    assert math.isclose(heading_deg_between(src, EnuPoint3D(x=10.0, y=0.0, z=40.0)), 90.0, abs_tol=1e-6)
    assert math.isclose(heading_deg_between(src, EnuPoint3D(x=0.0, y=-10.0, z=40.0)), 180.0, abs_tol=1e-6)
    assert math.isclose(heading_deg_between(src, EnuPoint3D(x=-10.0, y=0.0, z=40.0)), 270.0, abs_tol=1e-6)

    assert math.isclose(gimbal_pitch_to_target(src, EnuPoint3D(x=0.0, y=0.0, z=0.0)), -90.0, abs_tol=1e-6)
    assert math.isclose(gimbal_pitch_to_target(src, EnuPoint3D(x=40.0, y=0.0, z=0.0)), -45.0, abs_tol=1e-6)
    assert math.isclose(gimbal_pitch_to_target(src, EnuPoint3D(x=10.0, y=0.0, z=100.0)), 15.0, abs_tol=1e-6)


# ---------------------------------------------------------------------------
# 2. Orbit 3D Planner
# ---------------------------------------------------------------------------


def test_generate_orbit_waypoints_constant_radius_and_poi_pointing() -> None:
    center_enu = EnuPoint3D(x=40.0, y=60.0, z=10.0)
    center_wgs = enu_to_wgs84(center_enu, DEFAULT_ORIGIN)

    waypoints = generate_orbit_waypoints(
        origin=DEFAULT_ORIGIN,
        center_wgs84=center_wgs,
        radius_m=25.0,
        alt_agl=35.0,
        num_waypoints=12,
        speed_mps=4.0,
        clockwise=True,
    )

    assert len(waypoints) == 12
    for idx, wp in enumerate(waypoints):
        assert wp.index == idx
        assert wp.heading_mode == "poi"
        assert wp.gimbal_pitch_deg < 0.0
        dist_xy = math.hypot(wp.enu.x - center_enu.x, wp.enu.y - center_enu.y)
        assert math.isclose(dist_xy, 25.0, abs_tol=0.1)
        assert math.isclose(wp.enu.z, 35.0, abs_tol=1e-6)
        assert math.isclose(wp.wgs84.alt_agl, 35.0, abs_tol=1e-6)


def test_generate_orbit_waypoints_helical_spiral() -> None:
    center_wgs = enu_to_wgs84(EnuPoint3D(x=0.0, y=0.0, z=5.0), DEFAULT_ORIGIN)
    waypoints = generate_orbit_waypoints(
        origin=DEFAULT_ORIGIN,
        center_wgs84=center_wgs,
        radius_m=20.0,
        alt_agl=20.0,
        end_alt_agl=50.0,
        num_waypoints=10,
    )
    assert math.isclose(waypoints[0].enu.z, 20.0, abs_tol=1e-6)
    assert math.isclose(waypoints[-1].enu.z, 50.0, abs_tol=1e-6)
    assert all(waypoints[i].enu.z < waypoints[i + 1].enu.z for i in range(len(waypoints) - 1))


# ---------------------------------------------------------------------------
# 3. Boustrophedon Grid Survey Planner
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("angle_deg", [0.0, 35.0, 90.0])
def test_generate_grid_waypoints_inside_polygon(angle_deg: float) -> None:
    enu_corners = [(0.0, 0.0), (80.0, 0.0), (90.0, 60.0), (10.0, 70.0)]
    poly_enu = Polygon(enu_corners)
    poly_wgs = [
        LatLonPoint(
            lat=enu_to_wgs84(EnuPoint3D(x=x, y=y, z=0.0), DEFAULT_ORIGIN).lat,
            lon=enu_to_wgs84(EnuPoint3D(x=x, y=y, z=0.0), DEFAULT_ORIGIN).lon,
        )
        for x, y in enu_corners
    ]

    waypoints = generate_grid_waypoints(
        origin=DEFAULT_ORIGIN,
        polygon_wgs84=poly_wgs,
        alt_agl=40.0,
        spacing_m=15.0,
        angle_deg=angle_deg,
        speed_mps=5.0,
        gimbal_pitch_deg=-90.0,
    )

    assert len(waypoints) >= 6
    buffered_poly = poly_enu.buffer(0.5)
    for wp in waypoints:
        assert wp.heading_mode == "auto_course"
        assert wp.action == "take_photo"
        assert math.isclose(wp.enu.z, 40.0, abs_tol=1e-6)
        assert buffered_poly.contains(Point(wp.enu.x, wp.enu.y))


# ---------------------------------------------------------------------------
# 4. Corridor Planner
# ---------------------------------------------------------------------------


def test_generate_corridor_single_and_dual_pass() -> None:
    p0 = enu_to_wgs84(EnuPoint3D(x=0.0, y=0.0, z=35.0), DEFAULT_ORIGIN)
    p1 = enu_to_wgs84(EnuPoint3D(x=0.0, y=100.0, z=35.0), DEFAULT_ORIGIN)

    single = generate_corridor_waypoints(DEFAULT_ORIGIN, [p0, p1], alt_agl=35.0, width_m=0.0)
    assert len(single) == 2

    dual = generate_corridor_waypoints(DEFAULT_ORIGIN, [p0, p1], alt_agl=35.0, width_m=20.0)
    assert len(dual) == 4
    xs = [round(wp.enu.x, 2) for wp in dual]
    assert -10.0 in xs and 10.0 in xs


# ---------------------------------------------------------------------------
# 5. 3D A* Pathfinder & Mission Validator with NFZ
# ---------------------------------------------------------------------------


def _make_square_nfz(
    nfz_id: str,
    cx: float,
    cy: float,
    half_size: float,
    min_alt_agl: float = 0.0,
    max_alt_agl: float = 120.0,
) -> NoFlyZone:
    corners = [
        (cx - half_size, cy - half_size),
        (cx + half_size, cy - half_size),
        (cx + half_size, cy + half_size),
        (cx - half_size, cy + half_size),
    ]
    verts = [
        LatLonPoint(
            lat=enu_to_wgs84(EnuPoint3D(x=x, y=y, z=0.0), DEFAULT_ORIGIN).lat,
            lon=enu_to_wgs84(EnuPoint3D(x=x, y=y, z=0.0), DEFAULT_ORIGIN).lon,
        )
        for x, y in corners
    ]
    return NoFlyZone(
        id=nfz_id,
        name=f"Zone {nfz_id}",
        vertices_wgs84=verts,
        min_alt_agl=min_alt_agl,
        max_alt_agl=max_alt_agl,
    )


def _make_waypoint(wp_id: str, index: int, enu: EnuPoint3D) -> MissionWaypoint:
    return MissionWaypoint(
        id=wp_id,
        index=index,
        wgs84=enu_to_wgs84(enu, DEFAULT_ORIGIN),
        enu=enu,
        speed_mps=5.0,
    )


def test_nfz_blocking_and_auto_reroute_around() -> None:
    start_enu = EnuPoint3D(x=0.0, y=0.0, z=30.0)
    goal_enu = EnuPoint3D(x=0.0, y=120.0, z=30.0)
    nfz = _make_square_nfz("nfz-tall", cx=0.0, cy=60.0, half_size=20.0, min_alt_agl=0.0, max_alt_agl=120.0)

    assert segment_intersects_nfz(start_enu, goal_enu, [nfz], DEFAULT_ORIGIN) == ["nfz-tall"]

    mission = MissionPlan(
        mission_id="test-nfz-around",
        name="NFZ Lateral Avoidance",
        origin=DEFAULT_ORIGIN,
        waypoints=[
            _make_waypoint("wp-0", 0, start_enu),
            _make_waypoint("wp-1", 1, goal_enu),
        ],
        no_fly_zones=[nfz],
    )

    # Without auto-reroute -> unsafe
    unsafe_plan = validate_and_finalize_mission(mission, auto_reroute_nfz=False)
    assert unsafe_plan.stats.is_safe is False
    assert any("nfz-tall" in w for w in unsafe_plan.stats.validation_warnings)

    # With auto-reroute -> safe detour around the NFZ
    safe_plan = validate_and_finalize_mission(mission, auto_reroute_nfz=True)
    assert safe_plan.stats.is_safe is True
    assert len(safe_plan.waypoints) > 2
    assert safe_plan.stats.total_distance_m > 120.0
    assert safe_plan.stats.validation_warnings == []


def test_nfz_auto_reroute_over_low_obstacle() -> None:
    start_enu = EnuPoint3D(x=0.0, y=0.0, z=20.0)
    goal_enu = EnuPoint3D(x=0.0, y=120.0, z=20.0)
    # Wide obstacle (80m wide) but low ceiling (30m AGL) -> A* climbs over it cleanly
    low_nfz = _make_square_nfz("nfz-low", cx=0.0, cy=60.0, half_size=40.0, min_alt_agl=0.0, max_alt_agl=30.0)

    safe_pts = find_safe_path_3d(start_enu, goal_enu, [low_nfz], DEFAULT_ORIGIN)
    assert len(safe_pts) >= 3
    for i in range(len(safe_pts) - 1):
        assert segment_intersects_nfz(safe_pts[i], safe_pts[i + 1], [low_nfz], DEFAULT_ORIGIN) == []

    mission = MissionPlan(
        mission_id="test-nfz-over",
        name="NFZ Vertical Climb",
        origin=DEFAULT_ORIGIN,
        waypoints=[
            _make_waypoint("wp-0", 0, start_enu),
            _make_waypoint("wp-1", 1, goal_enu),
        ],
        no_fly_zones=[low_nfz],
    )
    safe_plan = validate_and_finalize_mission(mission, auto_reroute_nfz=True)
    assert safe_plan.stats.is_safe is True
    assert safe_plan.stats.max_alt_agl > 30.0


def test_validator_flags_altitude_limit_violation() -> None:
    wp0 = _make_waypoint("wp-0", 0, EnuPoint3D(x=0.0, y=0.0, z=150.0))
    mission = MissionPlan(
        mission_id="test-alt",
        name="Too High",
        origin=DEFAULT_ORIGIN,
        waypoints=[wp0],
    )
    validated = validate_and_finalize_mission(mission, max_allowed_alt_agl=120.0)
    assert validated.stats.is_safe is False
    assert any("120.0m" in w for w in validated.stats.validation_warnings)
