import { describe, expect, it } from 'vitest';
import type { MissionPlan, MissionWaypoint } from '../../types/mission';
import { DEFAULT_ORIGIN, enuToWgs84, wgs84ToEnu } from '../coordinates';
import {
  buildMissionTimeline,
  computeCameraFootprintEnu,
  sampleMissionAtTime,
} from '../previewEngine';

function makeWaypoint(
  index: number,
  x: number,
  y: number,
  z: number,
  overrides: Partial<MissionWaypoint> = {}
): MissionWaypoint {
  const enu = { x, y, z };
  return {
    id: `wp-${index}`,
    index,
    enu,
    wgs84: enuToWgs84(enu, DEFAULT_ORIGIN),
    speed_mps: 10.0,
    heading_mode: 'auto_course',
    fixed_heading_deg: 0.0,
    gimbal_pitch_deg: -45.0,
    action: 'fly_through',
    hover_sec: 0.0,
    acceptance_radius_m: 1.5,
    ...overrides,
  };
}

function makeMission(waypoints: MissionWaypoint[]): MissionPlan {
  return {
    mission_id: 'test-mission',
    name: 'Test Mission',
    origin: DEFAULT_ORIGIN,
    poi: null,
    waypoints,
    no_fly_zones: [],
    stats: {
      total_distance_m: 0,
      estimated_duration_sec: 0,
      estimated_battery_pct: 0,
      max_alt_agl: 0,
      is_safe: true,
      validation_warnings: [],
    },
  };
}

describe('WGS84 <-> ENU frozen contract vectors', () => {
  it('matches origin vector within 1e-9', () => {
    const wgs = enuToWgs84({ x: 0.0, y: 0.0, z: 30.0 }, DEFAULT_ORIGIN);
    expect(Math.abs(wgs.lat - 45.0766)).toBeLessThan(1e-9);
    expect(Math.abs(wgs.lon - 7.5750)).toBeLessThan(1e-9);
    expect(wgs.alt_agl).toBeCloseTo(30.0, 9);

    const enu = wgs84ToEnu(wgs, DEFAULT_ORIGIN);
    expect(Math.abs(enu.x)).toBeLessThan(1e-9);
    expect(Math.abs(enu.y)).toBeLessThan(1e-9);
    expect(enu.z).toBeCloseTo(30.0, 9);
  });

  it('matches 100m North vector', () => {
    const wgs = enuToWgs84({ x: 0.0, y: 100.0, z: 45.0 }, DEFAULT_ORIGIN);
    expect(Math.abs(wgs.lat - 45.0774983)).toBeLessThan(1e-6);
    expect(Math.abs(wgs.lon - 7.5750)).toBeLessThan(1e-7);
    expect(wgs.alt_agl).toBeCloseTo(45.0, 9);
  });

  it('matches 100m East, -50m North vector', () => {
    const wgs = enuToWgs84({ x: 100.0, y: -50.0, z: 25.0 }, DEFAULT_ORIGIN);
    expect(Math.abs(wgs.lat - 45.0761508)).toBeLessThan(1e-6);
    expect(Math.abs(wgs.lon - 7.5762721)).toBeLessThan(1e-6);
    expect(wgs.alt_agl).toBeCloseTo(25.0, 9);
  });

  it('preserves round-trip accuracy within 1e-4 meters', () => {
    const original = { x: -135.42, y: 248.75, z: 62.5 };
    const roundTrip = wgs84ToEnu(enuToWgs84(original, DEFAULT_ORIGIN), DEFAULT_ORIGIN);
    expect(Math.abs(roundTrip.x - original.x)).toBeLessThan(1e-4);
    expect(Math.abs(roundTrip.y - original.y)).toBeLessThan(1e-4);
    expect(Math.abs(roundTrip.z - original.z)).toBeLessThan(1e-4);
  });
});

describe('previewEngine timeline & sampling', () => {
  it('interpolates midpoint position and heading along segment', () => {
    const wp0 = makeWaypoint(0, 0, 0, 30, { gimbal_pitch_deg: -30 });
    const wp1 = makeWaypoint(1, 100, 0, 50, {
      speed_mps: 10,
      gimbal_pitch_deg: -60,
    });
    const mission = makeMission([wp0, wp1]);

    const timeline = buildMissionTimeline(mission);
    const expectedDist = Math.sqrt(100 * 100 + 20 * 20);
    expect(timeline.totalDurationSec).toBeCloseTo(expectedDist / 10, 5);

    const midSample = sampleMissionAtTime(mission, timeline.totalDurationSec / 2);
    expect(midSample.positionEnu.x).toBeCloseTo(50, 4);
    expect(midSample.positionEnu.y).toBeCloseTo(0, 4);
    expect(midSample.positionEnu.z).toBeCloseTo(40, 4);
    expect(midSample.headingDeg).toBeCloseTo(90, 4); // East = 90 deg
    expect(midSample.gimbalPitchDeg).toBeCloseTo(-45, 4);
    expect(midSample.isHovering).toBe(false);
    expect(midSample.progressPct).toBeCloseTo(50, 3);
  });

  it('holds pose steady during hover_sec', () => {
    const wp0 = makeWaypoint(0, 0, 0, 30);
    const wp1 = makeWaypoint(1, 0, 50, 30, {
      speed_mps: 10,
      action: 'hover',
      hover_sec: 5.0,
    });
    const wp2 = makeWaypoint(2, 50, 50, 30, { speed_mps: 10 });
    const mission = makeMission([wp0, wp1, wp2]);

    const timeline = buildMissionTimeline(mission);
    // 5s flight to wp1 + 5s hover at wp1 + 5s flight to wp2 = 15s
    expect(timeline.totalDurationSec).toBeCloseTo(15.0, 5);

    const hoverSample = sampleMissionAtTime(mission, 7.5);
    expect(hoverSample.isHovering).toBe(true);
    expect(hoverSample.activeWaypointIndex).toBe(1);
    expect(hoverSample.positionEnu.x).toBeCloseTo(0, 5);
    expect(hoverSample.positionEnu.y).toBeCloseTo(50, 5);
    expect(hoverSample.positionEnu.z).toBeCloseTo(30, 5);
  });

  it('points heading toward POI when heading_mode is poi', () => {
    const wp0 = makeWaypoint(0, 0, 0, 30, { heading_mode: 'poi' });
    const wp1 = makeWaypoint(1, 0, 100, 30, { heading_mode: 'poi' });
    const mission = makeMission([wp0, wp1]);
    mission.poi = enuToWgs84({ x: 50, y: 50, z: 10 }, DEFAULT_ORIGIN);

    const mid = sampleMissionAtTime(mission, 5.0);
    // At (0, 50), POI is at (50, 50) -> due East (90 deg)
    expect(mid.headingDeg).toBeCloseTo(90, 3);
  });
});

describe('computeCameraFootprintEnu', () => {
  it('computes symmetric rectangular footprint for nadir gimbal (-90 deg)', () => {
    const alt = 50.0;
    const hFov = 60.0;
    const vFov = 42.0;
    const corners = computeCameraFootprintEnu(
      { x: 10, y: 20, z: alt },
      0.0,
      -90.0,
      hFov,
      vFov
    );

    expect(corners).toHaveLength(4);
    const halfWidth = alt * Math.tan((hFov / 2) * (Math.PI / 180));
    const halfHeight = alt * Math.tan((vFov / 2) * (Math.PI / 180));

    // Top-left, top-right, bottom-right, bottom-left
    expect(corners[0].x).toBeCloseTo(10 - halfWidth, 4);
    expect(corners[0].y).toBeCloseTo(20 + halfHeight, 4);
    expect(corners[0].z).toBe(0);

    expect(corners[1].x).toBeCloseTo(10 + halfWidth, 4);
    expect(corners[1].y).toBeCloseTo(20 + halfHeight, 4);
    expect(corners[1].z).toBe(0);

    expect(corners[2].x).toBeCloseTo(10 + halfWidth, 4);
    expect(corners[2].y).toBeCloseTo(20 - halfHeight, 4);
    expect(corners[2].z).toBe(0);

    expect(corners[3].x).toBeCloseTo(10 - halfWidth, 4);
    expect(corners[3].y).toBeCloseTo(20 - halfHeight, 4);
    expect(corners[3].z).toBe(0);
  });

  it('clamps footprint rays to max 180m when gimbal looks near horizon', () => {
    const corners = computeCameraFootprintEnu({ x: 0, y: 0, z: 30 }, 0, 0, 60, 42);
    expect(corners).toHaveLength(4);
    for (const c of corners) {
      const dist = Math.hypot(c.x, c.y);
      expect(dist).toBeLessThanOrEqual(180.001);
      expect(c.z).toBe(0);
    }
  });
});
