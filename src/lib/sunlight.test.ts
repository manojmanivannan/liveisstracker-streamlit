import { describe, expect, it } from 'vitest';
import {
  AU_KM,
  EARTH_SHADOW_RADIUS_KM,
  getSubSolarPoint,
  getSunEciKm,
  isSunlit,
} from './sunlight';

describe('getSunEciKm & getSubSolarPoint', () => {
  it('returns Sun ECI vector scaled from AU to kilometres', () => {
    const sun = getSunEciKm(new Date('2026-12-23T17:50:00Z'));
    const distKm = Math.hypot(sun.x, sun.y, sun.z);
    // Earth-Sun distance stays within ~0.983..1.017 AU
    expect(distKm).toBeGreaterThan(0.98 * AU_KM);
    expect(distKm).toBeLessThan(1.02 * AU_KM);
  });

  it('computes winter solstice sub-solar latitude near -23.4°', () => {
    const solstice = getSubSolarPoint(new Date('2026-12-23T17:50:00Z'));
    expect(solstice.lat).toBeCloseTo(-23.43, 1);
    expect(solstice.lon).toBeCloseTo(-88.76, 1);
    expect(solstice.lat).toBeGreaterThanOrEqual(-90);
    expect(solstice.lat).toBeLessThanOrEqual(90);
    expect(solstice.lon).toBeGreaterThanOrEqual(-180);
    expect(solstice.lon).toBeLessThanOrEqual(180);
  });

  it('computes June solstice sub-solar latitude near +23.4°', () => {
    const june = getSubSolarPoint(new Date('2026-06-21T12:00:00Z'));
    expect(june.lat).toBeCloseTo(23.44, 1);
    expect(Math.abs(june.lon)).toBeLessThan(2);
  });
});

describe('isSunlit', () => {
  const sunAlongPlusX = { x: AU_KM, y: 0, z: 0 };

  it('returns true when satellite is on the Sun-facing hemisphere', () => {
    expect(isSunlit({ x: 6800, y: 0, z: 0 }, sunAlongPlusX)).toBe(true);
    expect(isSunlit({ x: 100, y: 6790, z: 0 }, sunAlongPlusX)).toBe(true);
    expect(isSunlit({ x: 0, y: 6800, z: 0 }, sunAlongPlusX)).toBe(true);
  });

  it('returns true on the night side when outside the 6371 km Earth shadow cylinder', () => {
    // High-altitude / terminator grazing satellite outside Earth umbra
    expect(isSunlit({ x: -2000, y: EARTH_SHADOW_RADIUS_KM + 100, z: 0 }, sunAlongPlusX)).toBe(true);
    expect(isSunlit({ x: -1000, y: 0, z: 6800 }, sunAlongPlusX)).toBe(true);
    // Exact boundary (perpDist === 6371 km) is outside strict `< 6371` umbra
    expect(isSunlit({ x: -6800, y: EARTH_SHADOW_RADIUS_KM, z: 0 }, sunAlongPlusX)).toBe(true);
  });

  it('returns false behind Earth inside the 6371 km cylindrical umbra', () => {
    expect(isSunlit({ x: -6800, y: 0, z: 0 }, sunAlongPlusX)).toBe(false);
    expect(isSunlit({ x: -6800, y: 3000, z: 2000 }, sunAlongPlusX)).toBe(false);
    expect(isSunlit({ x: -6800, y: EARTH_SHADOW_RADIUS_KM - 1, z: 0 }, sunAlongPlusX)).toBe(false);
  });
});
