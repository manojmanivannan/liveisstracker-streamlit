import { describe, expect, it, vi } from 'vitest';
import { createPassCache, makePassCacheKey } from './passCache';
import type { FindPassesOptions, Pass } from './types';

const TLE_A = {
  line1: '1 25544U 98067A   26357.51045748  .00004187  00000+0  81399-4 0  9990',
  line2: '2 25544  51.6328  83.0428 0006747 159.0065 201.1202 15.49964450601105',
  epoch: '2026-12-23T12:15:03.526Z',
};

const TLE_B = {
  ...TLE_A,
  epoch: '2026-12-23T14:15:03.526Z',
};

const LONDON = { lat: 51.5074, lon: -0.1278 };
const TOKYO = { lat: 35.6762, lon: 139.6503 };
const PARIS = { lat: 48.8566, lon: 2.3522 };

function makeDummyPass(iso: string): Pass {
  const date = new Date(iso);
  return {
    riseTime: date,
    riseIso: iso,
    peakTime: date,
    peakIso: iso,
    setTime: date,
    setIso: iso,
    durationSec: 360,
    maxElevationDeg: 61,
    riseAzimuthDeg: 225,
    peakAzimuthDeg: 180,
    setAzimuthDeg: 90,
    riseCompass: 'SW',
    visibleWindowStartIso: iso,
    visibleWindowEndIso: iso,
    visible: true,
    reason: 'visible',
  };
}

describe('passCache', () => {
  it('formats cache keys as `${lat.toFixed(3)},${lon.toFixed(3)}@${tle.epoch}`', () => {
    expect(makePassCacheKey(LONDON, TLE_A.epoch)).toBe(
      '51.507,-0.128@2026-12-23T12:15:03.526Z',
    );
  });

  it('hits cache for identical city + epoch and misses on city or epoch change', () => {
    const cache = createPassCache(4);
    const compute = vi.fn((opts: FindPassesOptions) => [
      makeDummyPass(opts.tle.epoch),
    ]);

    const baseOpts: FindPassesOptions = {
      tle: TLE_A,
      observer: LONDON,
      from: new Date('2026-12-23T12:15:00Z'),
    };

    const first = cache.getOrCompute(baseOpts, compute);
    const second = cache.getOrCompute(
      { ...baseOpts, observer: { lat: 51.50741, lon: -0.12781 } },
      compute,
    );
    expect(compute).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);

    // Different city misses
    cache.getOrCompute({ ...baseOpts, observer: TOKYO }, compute);
    expect(compute).toHaveBeenCalledTimes(2);

    // Different TLE epoch misses
    cache.getOrCompute({ ...baseOpts, tle: TLE_B }, compute);
    expect(compute).toHaveBeenCalledTimes(3);

    // Switching back to London with TLE_A still hits cache
    const backToLondon = cache.getOrCompute(baseOpts, compute);
    expect(compute).toHaveBeenCalledTimes(3);
    expect(backToLondon).toBe(first);
  });

  it('evicts the least-recently-used entry when maxEntries is exceeded and never caches errors', () => {
    const cache = createPassCache(2);
    const compute = vi.fn(() => [makeDummyPass('2026-12-24T07:14:20.000Z')]);
    const from = new Date('2026-12-23T12:15:00Z');

    cache.getOrCompute({ tle: TLE_A, observer: LONDON, from }, compute);
    cache.getOrCompute({ tle: TLE_A, observer: TOKYO, from }, compute);
    // Touch London so Tokyo becomes least recently used
    cache.getOrCompute({ tle: TLE_A, observer: LONDON, from }, compute);
    // Insert Paris -> evicts Tokyo
    cache.getOrCompute({ tle: TLE_A, observer: PARIS, from }, compute);

    expect(cache.size()).toBe(2);
    expect(cache.has(makePassCacheKey(LONDON, TLE_A.epoch))).toBe(true);
    expect(cache.has(makePassCacheKey(PARIS, TLE_A.epoch))).toBe(true);
    expect(cache.has(makePassCacheKey(TOKYO, TLE_A.epoch))).toBe(false);

    // Throwing compute is never cached
    const failing = vi.fn(() => {
      throw new Error('boom');
    });
    expect(() =>
      cache.getOrCompute({ tle: TLE_B, observer: TOKYO, from }, failing),
    ).toThrow('boom');
    expect(cache.has(makePassCacheKey(TOKYO, TLE_B.epoch))).toBe(false);
  });
});
