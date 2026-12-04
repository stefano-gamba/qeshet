import type {
  GeoPoint3D,
  MissionPlan,
  MissionStats,
  MissionWaypoint,
  NoFlyZone,
  ReferenceOrigin,
} from '../types/mission';
import { DEFAULT_ORIGIN, enuToWgs84, wgs84ToEnu } from './coordinates';
import { buildMissionTimeline } from './previewEngine';

export function makeWaypointFromEnu(
  id: string,
  index: number,
  x: number,
  y: number,
  z: number,
  origin: ReferenceOrigin,
  overrides: Partial<MissionWaypoint> = {}
): MissionWaypoint {
  const enu = { x, y, z };
  return {
    id,
    index,
    enu,
    wgs84: enuToWgs84(enu, origin),
    speed_mps: 7.0,
    heading_mode: 'poi',
    fixed_heading_deg: 0.0,
    gimbal_pitch_deg: -35.0,
    action: 'fly_through',
    hover_sec: 0.0,
    acceptance_radius_m: 1.5,
    ...overrides,
  };
}

export function makeWaypointFromWgs84(
  id: string,
  index: number,
  wgs84: GeoPoint3D,
  origin: ReferenceOrigin,
  overrides: Partial<MissionWaypoint> = {}
): MissionWaypoint {
  return {
    id,
    index,
    wgs84,
    enu: wgs84ToEnu(wgs84, origin),
    speed_mps: 7.0,
    heading_mode: 'auto_course',
    fixed_heading_deg: 0.0,
    gimbal_pitch_deg: -45.0,
    action: 'fly_through',
    hover_sec: 0.0,
    acceptance_radius_m: 1.5,
    ...overrides,
  };
}

export function recomputeMissionStats(mission: MissionPlan): MissionStats {
  const timeline = buildMissionTimeline(mission);
  let totalDist = 0;
  for (const seg of timeline.segments) {
    totalDist += seg.distanceM;
  }

  let maxAlt = 0;
  const warnings: string[] = [];
  for (const wp of mission.waypoints) {
    if (wp.wgs84.alt_agl > maxAlt) {
      maxAlt = wp.wgs84.alt_agl;
    }
    if (wp.wgs84.alt_agl > 120.0) {
      warnings.push(`WP #${wp.index + 1} exceeds 120m AGL legal ceiling.`);
    }
  }

  const estimatedDurationSec = timeline.totalDurationSec;
  // Simple avionics estimate (~1.0% per 18s of flight + takeoff margin)
  const estimatedBatteryPct = Math.min(
    100.0,
    Math.round((estimatedDurationSec / 18.0 + (mission.waypoints.length > 0 ? 1.5 : 0)) * 10) / 10
  );

  if (estimatedBatteryPct > 80.0) {
    warnings.push('Estimated battery consumption exceeds 80%.');
  }

  return {
    total_distance_m: Math.round(totalDist * 10) / 10,
    estimated_duration_sec: Math.round(estimatedDurationSec * 10) / 10,
    estimated_battery_pct: estimatedBatteryPct,
    max_alt_agl: Math.round(maxAlt * 10) / 10,
    is_safe: warnings.length === 0,
    validation_warnings: warnings,
  };
}

export function createDefaultMission(): MissionPlan {
  const origin = DEFAULT_ORIGIN;
  const poi = enuToWgs84({ x: 35, y: 40, z: 12 }, origin);

  const waypoints: MissionWaypoint[] = [
    makeWaypointFromEnu('wp-1', 0, 0, 0, 28, origin, {
      speed_mps: 6.0,
      gimbal_pitch_deg: -30,
      action: 'hover',
      hover_sec: 2.0,
    }),
    makeWaypointFromEnu('wp-2', 1, 55, 10, 38, origin, {
      speed_mps: 8.0,
      gimbal_pitch_deg: -35,
    }),
    makeWaypointFromEnu('wp-3', 2, 72, 55, 44, origin, {
      speed_mps: 7.0,
      gimbal_pitch_deg: -42,
      action: 'take_photo',
      hover_sec: 2.5,
    }),
    makeWaypointFromEnu('wp-4', 3, 28, 82, 42, origin, {
      speed_mps: 7.5,
      gimbal_pitch_deg: -40,
    }),
    makeWaypointFromEnu('wp-5', 4, -8, 52, 34, origin, {
      speed_mps: 7.0,
      gimbal_pitch_deg: -35,
      action: 'take_photo',
      hover_sec: 2.0,
    }),
    makeWaypointFromEnu('wp-6', 5, 0, 0, 22, origin, {
      speed_mps: 6.0,
      heading_mode: 'auto_course',
      gimbal_pitch_deg: -60,
    }),
  ];

  const nfzCornersEnu = [
    { x: -75, y: 20, z: 0 },
    { x: -35, y: 20, z: 0 },
    { x: -35, y: 65, z: 0 },
    { x: -75, y: 65, z: 0 },
  ];

  const defaultNfz: NoFlyZone = {
    id: 'nfz-1',
    name: 'West Restricted Airspace',
    vertices_wgs84: nfzCornersEnu.map((pt) => {
      const wgs = enuToWgs84(pt, origin);
      return { lat: wgs.lat, lon: wgs.lon };
    }),
    min_alt_agl: 0.0,
    max_alt_agl: 75.0,
  };

  const baseMission: MissionPlan = {
    mission_id: 'demo-mission-01',
    name: 'Collegno 3D Orbit Inspection',
    origin,
    poi,
    waypoints,
    no_fly_zones: [defaultNfz],
    stats: {
      total_distance_m: 0,
      estimated_duration_sec: 0,
      estimated_battery_pct: 0,
      max_alt_agl: 0,
      is_safe: true,
      validation_warnings: [],
    },
  };

  return {
    ...baseMission,
    stats: recomputeMissionStats(baseMission),
  };
}
