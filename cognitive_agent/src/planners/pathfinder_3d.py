"""3D A* Obstacle Avoidance Pathfinder and No-Fly Zone collision detection.

Scientific grounding:
    P. E. Hart, N. J. Nilsson, B. Raphael (1968), "A Formal Basis for the
    Heuristic Determination of Minimum Cost Paths", IEEE Transactions on
    Systems Science and Cybernetics, 4(2), 100-107 — applied on a 26-connected
    3D ENU voxel graph with Euclidean heuristic, NFZ safety buffers, and
    line-of-sight string-pulling simplification.
"""

from __future__ import annotations

import heapq
import math
from dataclasses import dataclass
from typing import Any

from shapely.geometry import LineString, Point, Polygon
from shapely.prepared import prep

from src.geo.coordinates import wgs84_to_enu
from src.models.schemas import EnuPoint3D, GeoPoint3D, NoFlyZone, ReferenceOrigin


@dataclass(frozen=True)
class _PreparedNfz:
    nfz_id: str
    buffered_poly: Any
    prepared_poly: Any
    min_z: float
    max_z: float
    bounds: tuple[float, float, float, float]


def _prepare_nfzs(
    nfz_list: list[NoFlyZone],
    origin: ReferenceOrigin,
    safety_margin_m: float,
) -> list[_PreparedNfz]:
    prepared: list[_PreparedNfz] = []
    for nfz in nfz_list:
        enu_verts = [
            (
                wgs84_to_enu(GeoPoint3D(lat=v.lat, lon=v.lon, alt_agl=0.0), origin).x,
                wgs84_to_enu(GeoPoint3D(lat=v.lat, lon=v.lon, alt_agl=0.0), origin).y,
            )
            for v in nfz.vertices_wgs84
        ]
        poly = Polygon(enu_verts)
        if not poly.is_valid:
            poly = poly.buffer(0)
        if poly.is_empty:
            continue
        buffered = poly.buffer(safety_margin_m)
        min_z = max(0.0, nfz.min_alt_agl - safety_margin_m)
        max_z = nfz.max_alt_agl + safety_margin_m
        prepared.append(
            _PreparedNfz(
                nfz_id=nfz.id,
                buffered_poly=buffered,
                prepared_poly=prep(buffered),
                min_z=min_z,
                max_z=max_z,
                bounds=buffered.bounds,
            )
        )
    return prepared


def _point_in_prepared_nfz(x: float, y: float, z: float, nfz: _PreparedNfz) -> bool:
    if z < nfz.min_z or z > nfz.max_z:
        return False
    min_x, min_y, max_x, max_y = nfz.bounds
    if x < min_x or x > max_x or y < min_y or y > max_y:
        return False
    return bool(nfz.prepared_poly.intersects(Point(x, y)))


def _segment_hits_prepared_nfz(p1: EnuPoint3D, p2: EnuPoint3D, nfz: _PreparedNfz) -> bool:
    seg_min_z = min(p1.z, p2.z)
    seg_max_z = max(p1.z, p2.z)
    if seg_max_z < nfz.min_z or seg_min_z > nfz.max_z:
        return False

    # Fast 2D bounding-box reject
    min_x, min_y, max_x, max_y = nfz.bounds
    if max(p1.x, p2.x) < min_x or min(p1.x, p2.x) > max_x:
        return False
    if max(p1.y, p2.y) < min_y or min(p1.y, p2.y) > max_y:
        return False

    dx = p2.x - p1.x
    dy = p2.y - p1.y
    dz = p2.z - p1.z

    # Exact 2D check first
    if abs(dx) < 1e-9 and abs(dy) < 1e-9:
        if not nfz.prepared_poly.intersects(Point(p1.x, p1.y)):
            return False
    else:
        if not nfz.prepared_poly.intersects(LineString([(p1.x, p1.y), (p2.x, p2.y)])):
            return False

    # If the entire segment lies inside [min_z, max_z], 2D intersection is already exact
    if p1.z >= nfz.min_z and p1.z <= nfz.max_z and p2.z >= nfz.min_z and p2.z <= nfz.max_z:
        return True

    # Otherwise restrict parameter t in [0, 1] to the vertical slab [min_z, max_z]
    if abs(dz) > 1e-9:
        t0 = (nfz.min_z - p1.z) / dz
        t1 = (nfz.max_z - p1.z) / dz
        t_lo = max(0.0, min(t0, t1))
        t_hi = min(1.0, max(t0, t1))
        if t_lo <= t_hi:
            sub_p1 = (p1.x + dx * t_lo, p1.y + dy * t_lo)
            sub_p2 = (p1.x + dx * t_hi, p1.y + dy * t_hi)
            if abs(sub_p2[0] - sub_p1[0]) < 1e-9 and abs(sub_p2[1] - sub_p1[1]) < 1e-9:
                if nfz.prepared_poly.intersects(Point(sub_p1[0], sub_p1[1])):
                    return True
            else:
                if nfz.prepared_poly.intersects(LineString([sub_p1, sub_p2])):
                    return True

    # Explicit 1.0 m sampling along the 3D segment as additional guard
    dist_3d = math.sqrt(dx * dx + dy * dy + dz * dz)
    steps = max(1, int(math.ceil(dist_3d / 1.0)))
    for i in range(steps + 1):
        t = i / steps
        x = p1.x + dx * t
        y = p1.y + dy * t
        z = p1.z + dz * t
        if _point_in_prepared_nfz(x, y, z, nfz):
            return True

    return False


def segment_intersects_nfz(
    p1: EnuPoint3D,
    p2: EnuPoint3D,
    nfz_list: list[NoFlyZone],
    origin: ReferenceOrigin,
    safety_margin_m: float = 4.0,
) -> list[str]:
    """Return IDs of all NoFlyZones intersected by the 3D segment p1 -> p2."""
    if not nfz_list:
        return []
    prepared = _prepare_nfzs(nfz_list, origin, safety_margin_m)
    return [nfz.nfz_id for nfz in prepared if _segment_hits_prepared_nfz(p1, p2, nfz)]


def _segment_is_free_prepared(
    p1: EnuPoint3D,
    p2: EnuPoint3D,
    prepared: list[_PreparedNfz],
) -> bool:
    return not any(_segment_hits_prepared_nfz(p1, p2, nfz) for nfz in prepared)


def _string_pull(
    path: list[EnuPoint3D],
    prepared: list[_PreparedNfz],
) -> list[EnuPoint3D]:
    """Greedy line-of-sight smoothing to remove unnecessary intermediate A* nodes."""
    if len(path) <= 2:
        return path
    simplified: list[EnuPoint3D] = [path[0]]
    anchor = 0
    last_idx = len(path) - 1

    while anchor < last_idx:
        chosen = anchor + 1
        for candidate in range(last_idx, anchor, -1):
            if _segment_is_free_prepared(path[anchor], path[candidate], prepared):
                chosen = candidate
                break
        simplified.append(path[chosen])
        anchor = chosen

    return simplified


# 26-connected 3D neighbor offsets with precomputed Euclidean step multipliers
_NEIGHBORS_26: list[tuple[int, int, int, float]] = [
    (dx, dy, dz, math.sqrt(dx * dx + dy * dy + dz * dz))
    for dx in (-1, 0, 1)
    for dy in (-1, 0, 1)
    for dz in (-1, 0, 1)
    if not (dx == 0 and dy == 0 and dz == 0)
]


def find_safe_path_3d(
    start: EnuPoint3D,
    goal: EnuPoint3D,
    nfz_list: list[NoFlyZone],
    origin: ReferenceOrigin,
    resolution_m: float = 5.0,
    safety_margin_m: float = 5.0,
) -> list[EnuPoint3D]:
    """Compute a collision-free 3D path from ``start`` to ``goal`` avoiding NFZ prisms.

    Returns ``[start, goal]`` immediately if the direct segment is clear;
    otherwise runs 26-connected 3D A* followed by line-of-sight string-pulling.
    """
    if resolution_m <= 0.0:
        raise ValueError("resolution_m must be strictly positive")

    if not nfz_list:
        return [start, goal]

    prepared = _prepare_nfzs(nfz_list, origin, safety_margin_m)
    if _segment_is_free_prepared(start, goal, prepared):
        return [start, goal]

    # Compute metric ENU bounding box with 40m XY padding and [5m, 115m] altitude bounds
    xs = [start.x, goal.x]
    ys = [start.y, goal.y]
    for nfz in prepared:
        min_x, min_y, max_x, max_y = nfz.bounds
        xs.extend([min_x, max_x])
        ys.extend([min_y, max_y])

    pad_xy = 40.0
    box_min_x = min(xs) - pad_xy
    box_max_x = max(xs) + pad_xy
    box_min_y = min(ys) - pad_xy
    box_max_y = max(ys) + pad_xy
    box_min_z = min(5.0, start.z, goal.z)
    box_max_z = max(115.0, start.z, goal.z)

    def cell_to_enu(cell: tuple[int, int, int]) -> EnuPoint3D:
        return EnuPoint3D(
            x=start.x + cell[0] * resolution_m,
            y=start.y + cell[1] * resolution_m,
            z=start.z + cell[2] * resolution_m,
        )

    def heuristic(pt: EnuPoint3D) -> float:
        return math.sqrt(
            (goal.x - pt.x) ** 2 + (goal.y - pt.y) ** 2 + (goal.z - pt.z) ** 2
        )

    start_cell = (0, 0, 0)
    goal_cell = (
        int(round((goal.x - start.x) / resolution_m)),
        int(round((goal.y - start.y) / resolution_m)),
        int(round((goal.z - start.z) / resolution_m)),
    )

    open_heap: list[tuple[float, float, tuple[int, int, int]]] = []
    heapq.heappush(open_heap, (heuristic(start), 0.0, start_cell))

    came_from: dict[tuple[int, int, int], tuple[int, int, int]] = {}
    g_score: dict[tuple[int, int, int], float] = {start_cell: 0.0}
    closed: set[tuple[int, int, int]] = set()
    point_free_cache: dict[tuple[int, int, int], bool] = {start_cell: True}

    def is_cell_free(cell: tuple[int, int, int]) -> bool:
        cached = point_free_cache.get(cell)
        if cached is not None:
            return cached
        pt = cell_to_enu(cell)
        if (
            pt.x < box_min_x
            or pt.x > box_max_x
            or pt.y < box_min_y
            or pt.y > box_max_y
            or pt.z < box_min_z
            or pt.z > box_max_z
        ):
            point_free_cache[cell] = False
            return False
        free = not any(_point_in_prepared_nfz(pt.x, pt.y, pt.z, nfz) for nfz in prepared)
        point_free_cache[cell] = free
        return free

    found_cell: tuple[int, int, int] | None = None
    max_expansions = 40000
    expansions = 0

    while open_heap and expansions < max_expansions:
        _, curr_g, curr = heapq.heappop(open_heap)
        if curr in closed:
            continue
        closed.add(curr)
        expansions += 1

        curr_pt = cell_to_enu(curr)
        dist_to_goal = heuristic(curr_pt)
        if curr == goal_cell or (
            dist_to_goal <= resolution_m * 1.8
            and _segment_is_free_prepared(curr_pt, goal, prepared)
        ):
            found_cell = curr
            break

        for dx, dy, dz, step_mult in _NEIGHBORS_26:
            nxt = (curr[0] + dx, curr[1] + dy, curr[2] + dz)
            if nxt in closed:
                continue
            if not is_cell_free(nxt):
                continue

            tentative_g = curr_g + step_mult * resolution_m
            if tentative_g >= g_score.get(nxt, float("inf")):
                continue

            nxt_pt = cell_to_enu(nxt)
            if not _segment_is_free_prepared(curr_pt, nxt_pt, prepared):
                continue

            came_from[nxt] = curr
            g_score[nxt] = tentative_g
            f_score = tentative_g + heuristic(nxt_pt)
            heapq.heappush(open_heap, (f_score, tentative_g, nxt))

    if found_cell is None:
        # No collision-free path found within bounds; return direct segment so validator flags it
        return [start, goal]

    raw_cells: list[tuple[int, int, int]] = [found_cell]
    while raw_cells[-1] in came_from:
        raw_cells.append(came_from[raw_cells[-1]])
    raw_cells.reverse()

    raw_path = [cell_to_enu(c) for c in raw_cells]
    raw_path[0] = start
    if (
        math.sqrt(
            (raw_path[-1].x - goal.x) ** 2
            + (raw_path[-1].y - goal.y) ** 2
            + (raw_path[-1].z - goal.z) ** 2
        )
        > 1e-6
    ):
        raw_path.append(goal)
    else:
        raw_path[-1] = goal

    return _string_pull(raw_path, prepared)
