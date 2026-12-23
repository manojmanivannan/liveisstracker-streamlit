import { eciToEcf, gstime, jday, sunPos } from 'satellite.js';
import { ecefToGeodetic, type EciKm } from './propagate';

/** Astronomical Unit in kilometres (IAU 2012 exact definition). */
export const AU_KM = 149_597_870.7;

/** Mean Earth radius used for the cylindrical umbra shadow test (km). */
export const EARTH_SHADOW_RADIUS_KM = 6371;

export interface SubSolarCoordinates {
  readonly lat: number;
  readonly lon: number;
}

/**
 * Return the Sun's ECI position vector in kilometres.
 * Note: `satellite.js` `sunPos(jday(date)).rsun` returns AU, so we scale by `AU_KM`.
 */
export function getSunEciKm(date: Date): EciKm {
  const { rsun } = sunPos(jday(date));
  return {
    x: rsun[0] * AU_KM,
    y: rsun[1] * AU_KM,
    z: rsun[2] * AU_KM,
  };
}

/**
 * Compute the sub-solar point (`lat` in `[-90, 90]`, `lon` in `[-180, 180]`) at `date`.
 */
export function getSubSolarPoint(date: Date): SubSolarCoordinates {
  const sunEci = getSunEciKm(date);
  const sunEcf = eciToEcf(sunEci, gstime(date));
  const { lat, lon } = ecefToGeodetic(sunEcf);
  return { lat, lon };
}

/**
 * Cylindrical Earth umbra test: returns `true` when the satellite is sunlit.
 * Eclipsed iff `sat · ŝ < 0` AND `|sat − (sat · ŝ)ŝ| < 6371 km`.
 */
export function isSunlit(satEci: EciKm, sunEci: EciKm): boolean {
  const sunMag = Math.hypot(sunEci.x, sunEci.y, sunEci.z);
  if (sunMag === 0) return false;

  const sx = sunEci.x / sunMag;
  const sy = sunEci.y / sunMag;
  const sz = sunEci.z / sunMag;

  const proj = satEci.x * sx + satEci.y * sy + satEci.z * sz;
  if (proj >= 0) return true;

  const perpX = satEci.x - proj * sx;
  const perpY = satEci.y - proj * sy;
  const perpZ = satEci.z - proj * sz;
  const perpDistSq = perpX * perpX + perpY * perpY + perpZ * perpZ;

  return perpDistSq >= EARTH_SHADOW_RADIUS_KM * EARTH_SHADOW_RADIUS_KM;
}
