// Pure geometry helpers. Deliberately tiny — this is a prototype.
const EARTH_RADIUS_KM = 6371.0088;

export function haversineKm(
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number,
): number {
  const toRad = Math.PI / 180;
  const dLat = (bLat - aLat) * toRad;
  const dLng = (bLng - aLng) * toRad;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(aLat * toRad) * Math.cos(bLat * toRad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Shortest signed angular difference b - a, in degrees, wrapped to ±180. */
export function lngDelta(a: number, b: number): number {
  let d = ((b - a + 540) % 360) - 180;
  if (d === -180) d = 180;
  return d;
}

export function wrapLng(lng: number): number {
  return ((lng + 540) % 360) - 180;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function altitudeFraction(altKm: number): number {
  // globe.gl altitude is measured in globe radii.
  return Math.max(0, altKm) / EARTH_RADIUS_KM;
}

export interface City {
  name: string;
  lat: number;
  lng: number;
}

export const CITIES: City[] = [
  { name: 'London', lat: 51.5074, lng: -0.1278 },
  { name: 'Chennai', lat: 13.0827, lng: 80.2707 },
  { name: 'New York', lat: 40.7128, lng: -74.006 },
  { name: 'Sydney', lat: -33.8688, lng: 151.2093 },
];
