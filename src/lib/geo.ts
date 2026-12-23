/** Mean spherical Earth radius in kilometres. */
export const EARTH_RADIUS_KM = 6371;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export interface LatLon {
  readonly lat: number;
  readonly lon: number;
}

export type CompassPoint = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';

const COMPASS_POINTS: readonly CompassPoint[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/**
 * Great-circle surface distance in kilometres between two geographic coordinates
 * using the haversine formula on a sphere of radius 6,371 km.
 */
export function haversineDistanceKm(a: LatLon, b: LatLon): number {
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLon = (b.lon - a.lon) * DEG_TO_RAD;
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;

  const sinHalfDLat = Math.sin(dLat / 2);
  const sinHalfDLon = Math.sin(dLon / 2);
  const h =
    sinHalfDLat * sinHalfDLat +
    Math.cos(lat1) * Math.cos(lat2) * sinHalfDLon * sinHalfDLon;

  const clampedH = Math.max(0, Math.min(1, h));
  const centralAngle = 2 * Math.atan2(Math.sqrt(clampedH), Math.sqrt(1 - clampedH));
  return EARTH_RADIUS_KM * centralAngle;
}

/**
 * Initial forward azimuth (bearing) in degrees clockwise from true North in `[0, 360)`.
 */
export function initialBearingDeg(from: LatLon, to: LatLon): number {
  const lat1 = from.lat * DEG_TO_RAD;
  const lat2 = to.lat * DEG_TO_RAD;
  const dLon = (to.lon - from.lon) * DEG_TO_RAD;

  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);

  const deg = (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
  return deg === 360 || Object.is(deg, -0) ? 0 : deg;
}

/**
 * Convert any bearing/azimuth angle in degrees into an 8-point compass direction
 * (`N`, `NE`, `E`, `SE`, `S`, `SW`, `W`, `NW`), wrapping negative and >= 360° angles.
 */
export function bearingToCompass(deg: number): CompassPoint {
  const normalized = ((deg % 360) + 360) % 360;
  const index = Math.floor(((normalized + 22.5) % 360) / 45);
  return COMPASS_POINTS[index];
}

/**
 * Spherical-Earth horizon surface footprint radius in kilometres for a satellite
 * at `altitudeKm` above the surface: `R * acos(R / (R + h))` with `R = 6,371 km`.
 */
export function footprintRadiusKm(altitudeKm: number): number {
  if (!Number.isFinite(altitudeKm) || altitudeKm <= 0) {
    return 0;
  }
  const cosAngle = EARTH_RADIUS_KM / (EARTH_RADIUS_KM + altitudeKm);
  return EARTH_RADIUS_KM * Math.acos(Math.max(-1, Math.min(1, cosAngle)));
}

/**
 * Wrap any longitude angle in degrees (including `[0, 360)` from `wheretheiss.at` `solar_lon`)
 * into the standard `[-180, 180]` range.
 */
export function wrapLongitude(lon: number): number {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lon > 0 ? 180 : wrapped;
}
