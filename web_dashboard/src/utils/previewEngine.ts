import type {
  EnuPoint3D,
  GeoPoint3D,
  MissionPlan,
  MissionWaypoint,
} from '../types/mission';
import {
  DEG_TO_RAD,
  enuToWgs84,
  headingFromVelocityEnu,
  normalizeHeadingDeg,
  wgs84ToEnu,
} from './coordinates';

export interface TimelineSegment {
  fromIndex: number;
  toIndex: number;
  travelStartSec: number;
  arrivalSec: number;
  departureSec: number;
  distanceM: number;
  speedMps: number;
}

export interface MissionTimeline {
  segments: TimelineSegment[];
  waypointArrivalTimesSec: number[];
  initialHoverEndSec: number;
  totalDurationSec: number;
}

export interface PreviewSample {
  positionWgs84: GeoPoint3D;
  positionEnu: EnuPoint3D;
  headingDeg: number;
  gimbalPitchDeg: number;
  activeWaypointIndex: number;
  progressPct: number;
  isHovering: boolean;
}

const MAX_FOOTPRINT_RANGE_M = 180.0;

function distance3D(a: EnuPoint3D, b: EnuPoint3D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function computeHeadingForPose(
  wp: MissionWaypoint,
  positionEnu: EnuPoint3D,
  courseDx: number,
  courseDy: number,
  poiEnu: EnuPoint3D | null
): number {
  if (wp.heading_mode === 'fixed') {
    return normalizeHeadingDeg(wp.fixed_heading_deg);
  }
  if (wp.heading_mode === 'poi' && poiEnu !== null) {
    const dx = poiEnu.x - positionEnu.x;
    const dy = poiEnu.y - positionEnu.y;
    if (dx * dx + dy * dy > 1e-6) {
      return headingFromVelocityEnu(dx, dy);
    }
  }
  if (courseDx * courseDx + courseDy * courseDy > 1e-6) {
    return headingFromVelocityEnu(courseDx, courseDy);
  }
  return normalizeHeadingDeg(wp.fixed_heading_deg);
}

export function buildMissionTimeline(mission: MissionPlan): MissionTimeline {
  const waypoints = mission.waypoints;
  if (waypoints.length === 0) {
    return {
      segments: [],
      waypointArrivalTimesSec: [],
      initialHoverEndSec: 0,
      totalDurationSec: 0,
    };
  }

  const segments: TimelineSegment[] = [];
  const waypointArrivalTimesSec: number[] = [0];
  const initialHoverEndSec = Math.max(0, waypoints[0].hover_sec);
  let cursorSec = initialHoverEndSec;

  for (let i = 0; i < waypoints.length - 1; i++) {
    const fromWp = waypoints[i];
    const toWp = waypoints[i + 1];
    const dist = distance3D(fromWp.enu, toWp.enu);
    const speed = Math.max(0.5, toWp.speed_mps);
    const travelSec = dist / speed;
    const travelStartSec = cursorSec;
    const arrivalSec = travelStartSec + travelSec;
    const hoverSec = Math.max(0, toWp.hover_sec);
    const departureSec = arrivalSec + hoverSec;

    segments.push({
      fromIndex: i,
      toIndex: i + 1,
      travelStartSec,
      arrivalSec,
      departureSec,
      distanceM: dist,
      speedMps: speed,
    });
    waypointArrivalTimesSec.push(arrivalSec);
    cursorSec = departureSec;
  }

  return {
    segments,
    waypointArrivalTimesSec,
    initialHoverEndSec,
    totalDurationSec: cursorSec,
  };
}

export function sampleMissionAtTime(
  mission: MissionPlan,
  timeSec: number
): PreviewSample {
  const waypoints = mission.waypoints;
  if (waypoints.length === 0) {
    const zeroEnu: EnuPoint3D = { x: 0, y: 0, z: 0 };
    return {
      positionEnu: zeroEnu,
      positionWgs84: enuToWgs84(zeroEnu, mission.origin),
      headingDeg: 0,
      gimbalPitchDeg: -45,
      activeWaypointIndex: -1,
      progressPct: 0,
      isHovering: false,
    };
  }

  const timeline = buildMissionTimeline(mission);
  const clampedT = Math.max(0, Math.min(timeSec, timeline.totalDurationSec));
  const progressPct =
    timeline.totalDurationSec > 1e-9
      ? (clampedT / timeline.totalDurationSec) * 100.0
      : 100.0;

  const poiEnu =
    mission.poi !== null ? wgs84ToEnu(mission.poi, mission.origin) : null;

  // Single waypoint or initial hover at waypoint 0
  if (waypoints.length === 1 || clampedT <= timeline.initialHoverEndSec) {
    const wp0 = waypoints[0];
    const nextWp = waypoints.length > 1 ? waypoints[1] : wp0;
    const headingDeg = computeHeadingForPose(
      wp0,
      wp0.enu,
      nextWp.enu.x - wp0.enu.x,
      nextWp.enu.y - wp0.enu.y,
      poiEnu
    );
    return {
      positionEnu: { ...wp0.enu },
      positionWgs84: enuToWgs84(wp0.enu, mission.origin),
      headingDeg,
      gimbalPitchDeg: wp0.gimbal_pitch_deg,
      activeWaypointIndex: 0,
      progressPct,
      isHovering: wp0.hover_sec > 0 && clampedT < timeline.initialHoverEndSec,
    };
  }

  for (const seg of timeline.segments) {
    const fromWp = waypoints[seg.fromIndex];
    const toWp = waypoints[seg.toIndex];
    const dx = toWp.enu.x - fromWp.enu.x;
    const dy = toWp.enu.y - fromWp.enu.y;

    if (clampedT <= seg.arrivalSec) {
      const span = seg.arrivalSec - seg.travelStartSec;
      const alpha = span > 1e-9 ? (clampedT - seg.travelStartSec) / span : 1.0;
      const positionEnu: EnuPoint3D = {
        x: lerp(fromWp.enu.x, toWp.enu.x, alpha),
        y: lerp(fromWp.enu.y, toWp.enu.y, alpha),
        z: lerp(fromWp.enu.z, toWp.enu.z, alpha),
      };
      const headingDeg = computeHeadingForPose(
        toWp,
        positionEnu,
        dx,
        dy,
        poiEnu
      );
      const gimbalPitchDeg = lerp(
        fromWp.gimbal_pitch_deg,
        toWp.gimbal_pitch_deg,
        alpha
      );
      return {
        positionEnu,
        positionWgs84: enuToWgs84(positionEnu, mission.origin),
        headingDeg,
        gimbalPitchDeg,
        activeWaypointIndex: seg.toIndex,
        progressPct,
        isHovering: false,
      };
    }

    if (clampedT <= seg.departureSec) {
      const positionEnu: EnuPoint3D = { ...toWp.enu };
      const headingDeg = computeHeadingForPose(
        toWp,
        positionEnu,
        dx,
        dy,
        poiEnu
      );
      return {
        positionEnu,
        positionWgs84: enuToWgs84(positionEnu, mission.origin),
        headingDeg,
        gimbalPitchDeg: toWp.gimbal_pitch_deg,
        activeWaypointIndex: seg.toIndex,
        progressPct,
        isHovering: true,
      };
    }
  }

  const lastIdx = waypoints.length - 1;
  const lastWp = waypoints[lastIdx];
  const prevWp = waypoints[Math.max(0, lastIdx - 1)];
  const headingDeg = computeHeadingForPose(
    lastWp,
    lastWp.enu,
    lastWp.enu.x - prevWp.enu.x,
    lastWp.enu.y - prevWp.enu.y,
    poiEnu
  );
  return {
    positionEnu: { ...lastWp.enu },
    positionWgs84: enuToWgs84(lastWp.enu, mission.origin),
    headingDeg,
    gimbalPitchDeg: lastWp.gimbal_pitch_deg,
    activeWaypointIndex: lastIdx,
    progressPct: 100.0,
    isHovering: false,
  };
}

/**
 * Computes the 4 ground-plane (z = 0) corners of the camera frustum in ENU coordinates.
 * Order: top-left, top-right, bottom-right, bottom-left.
 * Rays near or above the horizon are clamped to MAX_FOOTPRINT_RANGE_M (180 m).
 */
export function computeCameraFootprintEnu(
  droneEnu: EnuPoint3D,
  headingDeg: number,
  gimbalPitchDeg: number,
  hFovDeg = 60,
  vFovDeg = 42
): EnuPoint3D[] {
  const hRad = normalizeHeadingDeg(headingDeg) * DEG_TO_RAD;
  const pRad = gimbalPitchDeg * DEG_TO_RAD;

  // Optical axis (forward) in ENU: heading 0 = North (+Y), 90 = East (+X)
  const fx = Math.sin(hRad) * Math.cos(pRad);
  const fy = Math.cos(hRad) * Math.cos(pRad);
  const fz = Math.sin(pRad);

  // Camera right vector (horizontal, perpendicular to heading)
  const rx = Math.cos(hRad);
  const ry = -Math.sin(hRad);
  const rz = 0.0;

  // Camera up vector = right x forward
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  const tanH = Math.tan((hFovDeg * 0.5) * DEG_TO_RAD);
  const tanV = Math.tan((vFovDeg * 0.5) * DEG_TO_RAD);

  const cornerSigns: ReadonlyArray<[number, number]> = [
    [-1, 1],  // top-left
    [1, 1],   // top-right
    [1, -1],  // bottom-right
    [-1, -1], // bottom-left
  ];

  const altitude = Math.max(0.5, droneEnu.z);

  return cornerSigns.map(([sx, sy]): EnuPoint3D => {
    const rawX = fx + sx * tanH * rx + sy * tanV * ux;
    const rawY = fy + sx * tanH * ry + sy * tanV * uy;
    const rawZ = fz + sx * tanH * rz + sy * tanV * uz;

    const len = Math.sqrt(rawX * rawX + rawY * rawY + rawZ * rawZ);
    const dx = rawX / len;
    const dy = rawY / len;
    const dz = rawZ / len;

    if (dz < -1e-4) {
      const t = -altitude / dz;
      const clampedT = Math.min(t, MAX_FOOTPRINT_RANGE_M);
      const horizX = droneEnu.x + dx * clampedT;
      const horizY = droneEnu.y + dy * clampedT;
      return { x: horizX, y: horizY, z: 0.0 };
    }

    // Ray points near or above the horizon: project horizontally to MAX_FOOTPRINT_RANGE_M
    const horizLen = Math.sqrt(dx * dx + dy * dy);
    if (horizLen > 1e-6) {
      const scale = MAX_FOOTPRINT_RANGE_M / horizLen;
      return {
        x: droneEnu.x + dx * scale,
        y: droneEnu.y + dy * scale,
        z: 0.0,
      };
    }

    return {
      x: droneEnu.x + Math.sin(hRad) * MAX_FOOTPRINT_RANGE_M,
      y: droneEnu.y + Math.cos(hRad) * MAX_FOOTPRINT_RANGE_M,
      z: 0.0,
    };
  });
}
