import type { EnuPoint3D, GeoPoint3D, ReferenceOrigin } from '../types/mission';

export const EARTH_RADIUS_M = 6378137.0;
export const DEG_TO_RAD = Math.PI / 180.0;
export const RAD_TO_DEG = 180.0 / Math.PI;

export const DEFAULT_ORIGIN: ReferenceOrigin = {
  lat: 45.0766,
  lon: 7.5750,
  alt_msl: 290.0,
};

export function wgs84ToEnu(point: GeoPoint3D, origin: ReferenceOrigin): EnuPoint3D {
  const dLatRad = (point.lat - origin.lat) * DEG_TO_RAD;
  const dLonRad = (point.lon - origin.lon) * DEG_TO_RAD;
  const cosLat0 = Math.cos(origin.lat * DEG_TO_RAD);

  const x = dLonRad * EARTH_RADIUS_M * cosLat0;
  const y = dLatRad * EARTH_RADIUS_M;
  const z = point.alt_agl;

  return { x, y, z };
}

export function enuToWgs84(point: EnuPoint3D, origin: ReferenceOrigin): GeoPoint3D {
  const cosLat0 = Math.cos(origin.lat * DEG_TO_RAD);

  const lat = origin.lat + (point.y / EARTH_RADIUS_M) * RAD_TO_DEG;
  const lon = origin.lon + (point.x / (EARTH_RADIUS_M * cosLat0)) * RAD_TO_DEG;
  const alt_agl = point.z;

  return { lat, lon, alt_agl };
}

export function normalizeHeadingDeg(deg: number): number {
  return ((deg % 360.0) + 360.0) % 360.0;
}

export function headingFromVelocityEnu(vx: number, vy: number): number {
  return normalizeHeadingDeg(Math.atan2(vx, vy) * RAD_TO_DEG);
}
