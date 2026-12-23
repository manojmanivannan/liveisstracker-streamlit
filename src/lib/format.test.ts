import { describe, expect, it } from 'vitest';
import {
  PLACEHOLDER,
  formatAge,
  formatAltitudeKm,
  formatCoordinates,
  formatDistanceKm,
  formatDurationMinutes,
  formatLatitude,
  formatLongitude,
  formatOrbitalSpeed,
  formatPassDate,
  formatTimeHHMM,
} from './format';

describe('format helpers', () => {
  it('formats latitude and longitude to 2 decimal places with hemisphere', () => {
    expect(formatLatitude(51.5074)).toBe('51.51° N');
    expect(formatLatitude(-27.5199)).toBe('27.52° S');
    expect(formatLatitude(0)).toBe('0.00° N');
    expect(formatLongitude(-0.1278)).toBe('0.13° W');
    expect(formatLongitude(139.6917)).toBe('139.69° E');
    expect(formatLongitude(0)).toBe('0.00° E');
    expect(formatCoordinates(51.5074, -0.1278)).toBe('51.51° N, 0.13° W');
  });

  it('returns placeholder for missing or non-finite numeric values', () => {
    expect(formatLatitude(null)).toBe(PLACEHOLDER);
    expect(formatLongitude(undefined)).toBe(PLACEHOLDER);
    expect(formatCoordinates(NaN, 10)).toBe(PLACEHOLDER);
    expect(formatAltitudeKm(Infinity)).toBe(PLACEHOLDER);
    expect(formatOrbitalSpeed(null)).toBe(PLACEHOLDER);
    expect(formatDistanceKm(undefined)).toBe(PLACEHOLDER);
    expect(formatAge(NaN)).toBe(PLACEHOLDER);
  });

  it('formats altitude, orbital speed, and distance per spec', () => {
    expect(formatAltitudeKm(422.25005)).toBe('422.3 km');
    expect(formatOrbitalSpeed(27573.7964)).toBe('27,574 km/h (7.66 km/s)');
    expect(formatDistanceKm(1244.6)).toBe('1,245 km');
    expect(formatDistanceKm(0)).toBe('0 km');
  });

  it('formats compact elapsed ages across seconds, minutes, hours, and days', () => {
    expect(formatAge(-5)).toBe('0 s');
    expect(formatAge(18)).toBe('18 s');
    expect(formatAge(120)).toBe('2 min');
    expect(formatAge(42 * 60)).toBe('42 min');
    expect(formatAge(6 * 3600)).toBe('6 h');
    expect(formatAge(48 * 3600)).toBe('2 d');
  });

  it('formats 24-hour times, pass durations, and relative pass dates', () => {
    const now = new Date('2026-12-24T05:00:00Z');
    const todayPass = new Date('2026-12-24T07:15:00Z');
    const tomorrowPass = new Date('2026-12-25T00:05:00Z');
    const laterPass = new Date('2026-12-26T07:14:00Z');

    expect(formatTimeHHMM(todayPass, 'UTC')).toBe('07:15');
    expect(formatTimeHHMM(tomorrowPass, 'UTC')).toBe('00:05');
    expect(formatDurationMinutes(355)).toBe('6 min');
    expect(formatDurationMinutes(20)).toBe('1 min');

    expect(formatPassDate(todayPass, now, 'UTC')).toBe('Today');
    expect(formatPassDate(tomorrowPass, now, 'UTC')).toBe('Tomorrow');
    expect(formatPassDate(laterPass, now, 'UTC')).toBe('Sat 26 Dec');
  });
});
