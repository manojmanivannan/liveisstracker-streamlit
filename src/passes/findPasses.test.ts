import { describe, expect, it } from 'vitest';
import { findPasses } from './findPasses';
import type { PassTleInput } from './types';

// Captured ISS (ZARYA) TLE fixture from 2026-12-23 (epoch 26357.51045748)
const FIXTURE_TLE: PassTleInput = {
  line1: '1 25544U 98067A   26357.51045748  .00004187  00000+0  81399-4 0  9990',
  line2: '2 25544  51.6328  83.0428 0006747 159.0065 201.1202 15.49964450601105',
  epoch: '2026-12-23T12:15:03.526Z',
};

const LONDON = { lat: 51.5074, lon: -0.1278 };
const WINDOW_START = new Date('2026-12-23T12:15:00Z');

// Heavens-Above reference visible pass windows for London (2026-12-24..28 UTC)
const HEAVENS_ABOVE_LONDON_REF = [
  { start: '2026-12-24T07:14:20Z', end: '2026-12-24T07:20:37Z' },
  { start: '2026-12-25T06:27:37Z', end: '2026-12-25T06:32:28Z' },
  { start: '2026-12-26T07:14:39Z', end: '2026-12-26T07:19:50Z' },
  { start: '2026-12-27T06:27:42Z', end: '2026-12-27T06:31:59Z' },
  { start: '2026-12-28T05:41:20Z', end: '2026-12-28T05:43:55Z' },
] as const;

describe('findPasses', () => {
  it('finds visible passes over London for the 5-day fixture window with monotonic times and elevation >= 10°', () => {
    const passes = findPasses({
      tle: FIXTURE_TLE,
      observer: LONDON,
      from: WINDOW_START,
      horizonDays: 5,
      minElevationDeg: 10,
      maxPasses: 10,
    });

    expect(passes.length).toBeGreaterThanOrEqual(1);
    expect(passes.length).toBeLessThanOrEqual(10);

    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      expect(p.visible).toBe(true);
      expect(p.reason).toBe('visible');
      expect(p.maxElevationDeg).toBeGreaterThanOrEqual(10);
      expect(p.riseTime.getTime()).toBeLessThanOrEqual(p.peakTime.getTime());
      expect(p.peakTime.getTime()).toBeLessThanOrEqual(p.setTime.getTime());
      expect(p.riseIso).toBe(p.riseTime.toISOString());
      expect(p.peakIso).toBe(p.peakTime.toISOString());
      expect(p.setIso).toBe(p.setTime.toISOString());
      expect(p.durationSec).toBe(Math.round((p.setTime.getTime() - p.riseTime.getTime()) / 1000));
      expect(p.riseAzimuthDeg).toBeGreaterThanOrEqual(0);
      expect(p.riseAzimuthDeg).toBeLessThan(360);
      expect(p.peakAzimuthDeg).toBeGreaterThanOrEqual(0);
      expect(p.peakAzimuthDeg).toBeLessThan(360);
      expect(p.setAzimuthDeg).toBeGreaterThanOrEqual(0);
      expect(p.setAzimuthDeg).toBeLessThan(360);
      expect(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']).toContain(p.riseCompass);
      expect(p.visibleWindowStartIso).not.toBeNull();
      expect(p.visibleWindowEndIso).not.toBeNull();
      expect(Date.parse(p.visibleWindowStartIso!)).toBeLessThanOrEqual(
        Date.parse(p.visibleWindowEndIso!),
      );

      if (i > 0) {
        expect(p.riseTime.getTime()).toBeGreaterThan(passes[i - 1].setTime.getTime());
      }
    }
  });

  it('matches the Heavens-Above 2026-12-24..28 London reference snapshot within ±60 s', () => {
    const passes = findPasses({
      tle: FIXTURE_TLE,
      observer: LONDON,
      from: WINDOW_START,
      horizonDays: 5,
      minElevationDeg: 10,
      maxPasses: 10,
    });

    expect(passes.length).toBeGreaterThanOrEqual(HEAVENS_ABOVE_LONDON_REF.length);

    // Every Heavens-Above reference visible window matches within ±60 s on both start and end
    for (const ref of HEAVENS_ABOVE_LONDON_REF) {
      const refStartMs = Date.parse(ref.start);
      const refEndMs = Date.parse(ref.end);
      const match = passes.find(
        (p) =>
          p.visibleWindowStartIso !== null &&
          Math.abs(Date.parse(p.visibleWindowStartIso) - refStartMs) <= 60_000,
      );
      expect(match, `Expected visible pass matching ${ref.start}`).toBeDefined();
      const endDiffSec = Math.abs(Date.parse(match!.visibleWindowEndIso!) - refEndMs) / 1000;
      expect(endDiffSec).toBeLessThanOrEqual(60);
    }

    // Pinned rise & peak time of the full-sunlit 2026-12-24 morning pass (07:14:20Z / peak 07:17:29Z)
    const dec24FullPass = passes.find(
      (p) => Math.abs(p.riseTime.getTime() - Date.parse('2026-12-24T07:14:20Z')) <= 60_000,
    );
    expect(dec24FullPass).toBeDefined();
    expect(
      Math.abs(dec24FullPass!.peakTime.getTime() - Date.parse('2026-12-24T07:17:29Z')) / 1000,
    ).toBeLessThanOrEqual(60);
  });

  it('marks geometric passes with visible: false and daylight/eclipsed reason codes when not visible', () => {
    const allPasses = findPasses({
      tle: FIXTURE_TLE,
      observer: LONDON,
      from: WINDOW_START,
      horizonDays: 2,
      minElevationDeg: 10,
      maxPasses: 50,
      visibleOnly: false,
    });

    expect(allPasses.length).toBeGreaterThan(0);

    const daylightPasses = allPasses.filter((p) => !p.visible && p.reason === 'daylight');
    expect(daylightPasses.length).toBeGreaterThan(0);
    for (const p of daylightPasses) {
      expect(p.visible).toBe(false);
      expect(p.reason).toBe('daylight');
      expect(p.visibleWindowStartIso).toBeNull();
      expect(p.visibleWindowEndIso).toBeNull();
      expect(p.maxElevationDeg).toBeGreaterThanOrEqual(10);
      expect(p.riseTime.getTime()).toBeLessThanOrEqual(p.peakTime.getTime());
      expect(p.peakTime.getTime()).toBeLessThanOrEqual(p.setTime.getTime());
    }

    const eclipsedPasses = allPasses.filter((p) => !p.visible && p.reason === 'eclipsed');
    expect(eclipsedPasses.length).toBeGreaterThan(0);
    for (const p of eclipsedPasses) {
      expect(p.visible).toBe(false);
      expect(p.reason).toBe('eclipsed');
      expect(p.visibleWindowStartIso).toBeNull();
      expect(p.visibleWindowEndIso).toBeNull();
      expect(p.maxElevationDeg).toBeGreaterThanOrEqual(10);
    }
  });

  it('caps returned passes at maxPasses and handles invalid inputs by throwing', () => {
    const capped = findPasses({
      tle: FIXTURE_TLE,
      observer: LONDON,
      from: WINDOW_START,
      horizonDays: 5,
      maxPasses: 2,
    });
    expect(capped).toHaveLength(2);

    expect(() =>
      findPasses({
        tle: { line1: '', line2: '', epoch: FIXTURE_TLE.epoch },
        observer: LONDON,
        from: WINDOW_START,
      }),
    ).toThrow();

    expect(() =>
      findPasses({
        tle: FIXTURE_TLE,
        observer: { lat: 95, lon: 0 },
        from: WINDOW_START,
      }),
    ).toThrow();
  });
});
