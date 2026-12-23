import { describe, expect, it } from 'vitest';
import {
  EARTH_RADIUS_KM,
  bearingToCompass,
  footprintRadiusKm,
  haversineDistanceKm,
  initialBearingDeg,
  wrapLongitude,
} from './geo';

const LONDON = { lat: 51.5074, lon: -0.1278 };
const PARIS = { lat: 48.8566, lon: 2.3522 };
const NEW_YORK = { lat: 40.7128, lon: -74.006 };
const TOKYO = { lat: 35.6762, lon: 139.6503 };

describe('haversineDistanceKm', () => {
  it('computes accurate great-circle distances for known city pairs', () => {
    // London <-> New York is ~5,570 km
    const londonToNewYork = haversineDistanceKm(LONDON, NEW_YORK);
    expect(londonToNewYork).toBeGreaterThan(5555);
    expect(londonToNewYork).toBeLessThan(5585);

    // London <-> Paris is ~344 km
    const londonToParis = haversineDistanceKm(LONDON, PARIS);
    expect(londonToParis).toBeGreaterThan(340);
    expect(londonToParis).toBeLessThan(348);

    // London <-> Tokyo is ~9,560 km
    const londonToTokyo = haversineDistanceKm(LONDON, TOKYO);
    expect(londonToTokyo).toBeGreaterThan(9540);
    expect(londonToTokyo).toBeLessThan(9580);
  });

  it('is symmetric and handles identical and antipodal points cleanly', () => {
    expect(haversineDistanceKm(LONDON, LONDON)).toBe(0);
    expect(haversineDistanceKm(LONDON, NEW_YORK)).toBeCloseTo(
      haversineDistanceKm(NEW_YORK, LONDON),
      9,
    );

    // Exact antipodes on the equator: half-circumference = pi * R
    const antipodal = haversineDistanceKm({ lat: 0, lon: 0 }, { lat: 0, lon: 180 });
    expect(antipodal).toBeCloseTo(Math.PI * EARTH_RADIUS_KM, 6);

    // Arbitrary antipodes: London and its exact antipode
    const londonAntipode = { lat: -LONDON.lat, lon: LONDON.lon + 180 };
    expect(haversineDistanceKm(LONDON, londonAntipode)).toBeCloseTo(
      Math.PI * EARTH_RADIUS_KM,
      6,
    );
  });

  it('handles crossings over the antimeridian (±180°)', () => {
    const distance = haversineDistanceKm({ lat: 0, lon: 179.5 }, { lat: 0, lon: -179.5 });
    // 1 degree along the equator is ~111.195 km
    expect(distance).toBeCloseTo((Math.PI * EARTH_RADIUS_KM) / 180, 3);
  });
});

describe('initialBearingDeg and bearingToCompass', () => {
  it('computes cardinal initial bearings in [0, 360)', () => {
    expect(initialBearingDeg({ lat: 0, lon: 0 }, { lat: 10, lon: 0 })).toBeCloseTo(0, 6);
    expect(initialBearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: 10 })).toBeCloseTo(90, 6);
    expect(initialBearingDeg({ lat: 0, lon: 0 }, { lat: -10, lon: 0 })).toBeCloseTo(180, 6);
    expect(initialBearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: -10 })).toBeCloseTo(270, 6);

    // London -> Paris is approximately SSE (~148°)
    const londonToParis = initialBearingDeg(LONDON, PARIS);
    expect(londonToParis).toBeGreaterThan(145);
    expect(londonToParis).toBeLessThan(152);
    expect(bearingToCompass(londonToParis)).toBe('SE');

    // London -> New York initial great-circle heading is WNW (~288°)
    const londonToNy = initialBearingDeg(LONDON, NEW_YORK);
    expect(londonToNy).toBeGreaterThan(285);
    expect(londonToNy).toBeLessThan(292);
    expect(bearingToCompass(londonToNy)).toBe('W');
  });

  it('maps degrees to 8-point compass directions including wrapping and boundaries', () => {
    expect(bearingToCompass(0)).toBe('N');
    expect(bearingToCompass(22.4)).toBe('N');
    expect(bearingToCompass(22.5)).toBe('NE');
    expect(bearingToCompass(45)).toBe('NE');
    expect(bearingToCompass(90)).toBe('E');
    expect(bearingToCompass(135)).toBe('SE');
    expect(bearingToCompass(180)).toBe('S');
    expect(bearingToCompass(225)).toBe('SW');
    expect(bearingToCompass(270)).toBe('W');
    expect(bearingToCompass(315)).toBe('NW');
    expect(bearingToCompass(337.4)).toBe('NW');
    expect(bearingToCompass(337.5)).toBe('N');
    expect(bearingToCompass(359.9)).toBe('N');

    // Wrapping negative angles and >= 360°
    expect(bearingToCompass(360)).toBe('N');
    expect(bearingToCompass(405)).toBe('NE');
    expect(bearingToCompass(-90)).toBe('W');
    expect(bearingToCompass(-135)).toBe('SW');
    expect(bearingToCompass(-360)).toBe('N');
  });
});

describe('footprintRadiusKm', () => {
  it('computes the ISS horizon footprint radius at typical orbital altitude (~420 km)', () => {
    const r420 = footprintRadiusKm(420);
    // R * acos(R / (R + 420)) ≈ 2,252 km
    expect(r420).toBeGreaterThan(2245);
    expect(r420).toBeLessThan(2260);

    const r430 = footprintRadiusKm(430);
    expect(r430).toBeGreaterThan(2270);
    expect(r430).toBeLessThan(2290);
    expect(r430).toBeGreaterThan(r420);
  });

  it('returns 0 for non-positive or non-finite altitudes', () => {
    expect(footprintRadiusKm(0)).toBe(0);
    expect(footprintRadiusKm(-50)).toBe(0);
    expect(footprintRadiusKm(Number.NaN)).toBe(0);
  });
});

describe('wrapLongitude', () => {
  it('wraps [0, 360) and out-of-range longitudes into [-180, 180]', () => {
    expect(wrapLongitude(272.49204129867)).toBeCloseTo(-87.50795870133, 8);
    expect(wrapLongitude(0)).toBe(0);
    expect(wrapLongitude(180)).toBe(180);
    expect(wrapLongitude(-180)).toBe(-180);
    expect(wrapLongitude(181)).toBe(-179);
    expect(wrapLongitude(359)).toBe(-1);
    expect(wrapLongitude(360)).toBe(0);
    expect(wrapLongitude(-181)).toBe(179);
  });
});
