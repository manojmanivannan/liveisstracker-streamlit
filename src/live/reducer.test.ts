import { describe, expect, it } from 'vitest';
import { createSatrec, propagateEcef } from '../lib/propagate';
import {
  CLOCK_OFFSET_MAX_SEC,
  CORRECTION_BLEND_DURATION_MS,
  CORRECTION_SNAP_THRESHOLD_KM,
  FROZEN_RETRY_MS,
  POLL_BASE_MS,
  RATE_LIMIT_BACKOFF_MS,
  classifyStaleness,
  computeClockOffsetSec,
  computeCorrectionUpdate,
  computeErrorBackoffMs,
  computeResumePollDelayMs,
  createInitialLiveState,
  getServerNowSec,
  interpolateCorrection,
  reduce,
} from './reducer';
import type { LiveFix, StoredTle } from './types';

const LINE1 = '1 25544U 98067A   26357.51045748  .00004187  00000+0  81399-4 0  9990';
const LINE2 = '2 25544  51.6328  83.0428 0006747 159.0065 201.1202 15.49964450601105';
const SAMPLE_TLE: StoredTle = {
  line1: LINE1,
  line2: LINE2,
  epoch: '2026-12-23T12:15:03.526Z',
  fetchedAt: 1_798_040_000_000,
};

const FIX_BASE_TS = 1_798_048_152; // 2026-12-23T17:49:12Z

function makeFixAtPropagated(
  timestampSec: number,
  overrides: Partial<LiveFix> = {},
): LiveFix {
  const satrec = createSatrec(LINE1, LINE2);
  const prop = propagateEcef(satrec, new Date(timestampSec * 1000));
  if (!prop) throw new Error('Expected valid fixture propagation');

  return {
    lat: prop.geodetic.lat,
    lon: prop.geodetic.lon,
    altKm: prop.geodetic.altKm,
    velocityKmh: 27_573.8,
    visibility: 'daylight',
    timestamp: timestampSec,
    receivedAt: timestampSec * 1000,
    solarLat: -23.42,
    solarLon: -87.51,
    ...overrides,
  };
}

describe('correction rule (snap vs blend/lerp)', () => {
  it('blends over 1 s when |corrNew - corrOld| < 30 km', () => {
    const prev = { x: 1, y: 2, z: 3 };
    const next = { x: 11, y: 2, z: 3 }; // 10 km delta
    const update = computeCorrectionUpdate(prev, next, 10_000);

    expect(update.mode).toBe('blend');
    expect(update.deltaKm).toBeCloseTo(10, 6);
    expect(update.correctionEcef).toEqual(next);
    expect(update.blend).toEqual({
      from: prev,
      to: next,
      startMs: 10_000,
      durationMs: CORRECTION_BLEND_DURATION_MS,
    });
  });

  it('blends inclusively at the exact 30 km boundary', () => {
    const prev = { x: 0, y: 0, z: 0 };
    const next = { x: CORRECTION_SNAP_THRESHOLD_KM, y: 0, z: 0 }; // exactly 30 km
    const update = computeCorrectionUpdate(prev, next, 5_000);

    expect(update.mode).toBe('blend');
    expect(update.deltaKm).toBe(30);
    expect(update.blend).not.toBeNull();
  });

  it('snaps immediately when |corrNew - corrOld| > 30 km', () => {
    const prev = { x: 0, y: 0, z: 0 };
    const next = { x: 30.001, y: 0, z: 0 };
    const update = computeCorrectionUpdate(prev, next, 5_000);

    expect(update.mode).toBe('snap');
    expect(update.deltaKm).toBeGreaterThan(30);
    expect(update.correctionEcef).toEqual(next);
    expect(update.blend).toBeNull();
  });

  it('snaps immediately when reducedMotion is enabled even for small deltas', () => {
    const prev = { x: 0, y: 0, z: 0 };
    const next = { x: 0.5, y: 0.25, z: -0.1 };
    const update = computeCorrectionUpdate(prev, next, 5_000, true);

    expect(update.mode).toBe('snap');
    expect(update.correctionEcef).toEqual(next);
    expect(update.blend).toBeNull();
  });

  it('interpolates blend cleanly at t=0, t=500ms, t=1000ms, and clamps outside', () => {
    const blend = {
      from: { x: 0, y: 10, z: -20 },
      to: { x: 10, y: 30, z: 0 },
      startMs: 1_000,
      durationMs: 1_000,
    };

    expect(interpolateCorrection(blend, 500)).toEqual({ x: 0, y: 10, z: -20 });
    expect(interpolateCorrection(blend, 1_000)).toEqual({ x: 0, y: 10, z: -20 });
    expect(interpolateCorrection(blend, 1_500)).toEqual({ x: 5, y: 20, z: -10 });
    expect(interpolateCorrection(blend, 2_000)).toEqual({ x: 10, y: 30, z: 0 });
    expect(interpolateCorrection(blend, 5_000)).toEqual({ x: 10, y: 30, z: 0 });
    expect(interpolateCorrection(null, 1_500)).toBeNull();
  });

  it('re-seeds ring buffer and snaps in reducer when fix diverges > 30 km from SGP4', () => {
    const nowMs = FIX_BASE_TS * 1000;
    let state = reduce(createInitialLiveState(), {
      type: 'hydrate',
      tle: SAMPLE_TLE,
      fix: null,
      nowMs,
    });
    const initialBuffer = state.buffer;
    expect(initialBuffer).not.toBeNull();

    // Shift latitude by 1 degree (~111 km > 30 km) to force a snap.
    const baseFix = makeFixAtPropagated(FIX_BASE_TS);
    const farFix: LiveFix = { ...baseFix, lat: baseFix.lat + 1.0 };

    state = reduce(state, {
      type: 'fix',
      fix: farFix,
      requestStartMs: nowMs - 200,
      responseEndMs: nowMs,
    });

    expect(state.correctionEcef).not.toBeNull();
    expect(state.correctionBlend).toBeNull();
    expect(state.buffer).not.toBe(initialBuffer);
  });

  it('blends in reducer when fix is within 30 km and honors reducedMotion snap', () => {
    const nowMs = FIX_BASE_TS * 1000;
    const baseState = reduce(createInitialLiveState(), {
      type: 'hydrate',
      tle: SAMPLE_TLE,
      fix: null,
      nowMs,
    });

    // Small altitude offset (+2 km <= 30 km)
    const baseFix = makeFixAtPropagated(FIX_BASE_TS);
    const nearFix: LiveFix = { ...baseFix, altKm: baseFix.altKm + 2 };

    const blended = reduce(baseState, {
      type: 'fix',
      fix: nearFix,
      requestStartMs: nowMs - 100,
      responseEndMs: nowMs,
    });
    expect(blended.correctionBlend).not.toBeNull();
    expect(blended.correctionBlend?.durationMs).toBe(1_000);

    const snapped = reduce(baseState, {
      type: 'fix',
      fix: nearFix,
      requestStartMs: nowMs - 100,
      responseEndMs: nowMs,
      reducedMotion: true,
    });
    expect(snapped.correctionBlend).toBeNull();
    expect(snapped.correctionEcef).not.toBeNull();
  });

  it('snaps TLE refresh correction immediately when reducedMotion is enabled', () => {
    const nowMs = FIX_BASE_TS * 1000;
    const baseState = reduce(createInitialLiveState(), {
      type: 'hydrate',
      tle: SAMPLE_TLE,
      fix: null,
      nowMs,
    });

    const baseFix = makeFixAtPropagated(FIX_BASE_TS);
    const liveFix: LiveFix = { ...baseFix, altKm: baseFix.altKm + 2 };
    const liveState = reduce(baseState, {
      type: 'fix',
      fix: liveFix,
      requestStartMs: nowMs - 100,
      responseEndMs: nowMs,
      reducedMotion: true,
    });
    expect(liveState.correctionEcef).not.toBeNull();

    const refreshedTle: StoredTle = {
      ...SAMPLE_TLE,
      fetchedAt: nowMs + 7_200_000,
    };

    const blendedOnTle = reduce(liveState, {
      type: 'tle',
      tle: refreshedTle,
      nowMs: nowMs + 2_000,
    });
    expect(blendedOnTle.correctionEcef).not.toBeNull();
    expect(blendedOnTle.correctionBlend).not.toBeNull();

    const snappedOnTle = reduce(liveState, {
      type: 'tle',
      tle: refreshedTle,
      nowMs: nowMs + 2_000,
      reducedMotion: true,
    });
    expect(snappedOnTle.correctionEcef).not.toBeNull();
    expect(snappedOnTle.correctionBlend).toBeNull();
  });
});

describe('clock offset', () => {
  it('accepts offsets within ±300 s (inclusive)', () => {
    const startMs = 1_700_000_000_000;
    const endMs = 1_700_000_000_400; // midpoint = 1_700_000_000.2 s
    expect(computeClockOffsetSec(1_700_000_005, startMs, endMs, 0)).toBeCloseTo(4.8, 6);
    expect(computeClockOffsetSec(1_700_000_300, startMs, startMs, 0)).toBe(CLOCK_OFFSET_MAX_SEC);
    expect(computeClockOffsetSec(1_699_999_700, startMs, startMs, 0)).toBe(-CLOCK_OFFSET_MAX_SEC);
  });

  it('rejects offsets outside ±300 s and retains previous offset (0 before first fix)', () => {
    const startMs = 1_700_000_000_000;
    expect(computeClockOffsetSec(1_700_000_301, startMs, startMs, 0)).toBe(0);
    expect(computeClockOffsetSec(1_699_999_699, startMs, startMs, 12.5)).toBe(12.5);
  });

  it('computes serverNow using accepted clockOffsetSec', () => {
    expect(getServerNowSec(1_700_000_000_000, -15)).toBe(1_699_999_985);
  });
});

describe('polling backoff and rate limiting', () => {
  it('follows 5 → 10 → 20 → 40 → 60 s sequence with zero jitter', () => {
    const delays = [1, 2, 3, 4, 5, 6].map((failureCount) =>
      computeErrorBackoffMs({ failureCount, jitterFactor: 0 }),
    );
    expect(delays).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
  });

  it('applies ±20% jitter while enforcing a strict 5,000 ms floor', () => {
    // 5 s * 0.8 = 4 s -> clamped to 5,000 ms floor
    expect(computeErrorBackoffMs({ failureCount: 1, jitterFactor: -1 })).toBe(POLL_BASE_MS);
    expect(computeErrorBackoffMs({ failureCount: 1, jitterFactor: 1 })).toBe(6_000);

    // 10 s ±20% -> 8,000 ms .. 12,000 ms
    expect(computeErrorBackoffMs({ failureCount: 2, jitterFactor: -1 })).toBe(8_000);
    expect(computeErrorBackoffMs({ failureCount: 2, jitterFactor: 1 })).toBe(12_000);
  });

  it('jumps straight to max(60_000, retryAfterMs) on HTTP 429 or Retry-After', () => {
    expect(computeErrorBackoffMs({ failureCount: 1, httpStatus: 429, jitterFactor: -1 })).toBe(
      60_000,
    );
    expect(
      computeErrorBackoffMs({ failureCount: 1, httpStatus: 429, retryAfterMs: 120_000 }),
    ).toBe(120_000);
    expect(
      computeErrorBackoffMs({ failureCount: 1, httpStatus: 503, retryAfterMs: 15_000 }),
    ).toBe(60_000);
    expect(
      computeErrorBackoffMs({ failureCount: 1, httpStatus: 503, retryAfterMs: 90_000 }),
    ).toBe(90_000);
  });

  it('backs off to 60 s when X-Rate-Limit-Remaining < 20 on both success and error', () => {
    const nowMs = FIX_BASE_TS * 1000;
    const fix = makeFixAtPropagated(FIX_BASE_TS);

    const lowRateState = reduce(createInitialLiveState(), {
      type: 'fix',
      fix,
      requestStartMs: nowMs - 100,
      responseEndMs: nowMs,
      rateRemaining: 19,
    });
    expect(lowRateState.backoffMs).toBe(RATE_LIMIT_BACKOFF_MS);
    expect(lowRateState.rateRemaining).toBe(19);

    const healthyRateState = reduce(createInitialLiveState(), {
      type: 'fix',
      fix,
      requestStartMs: nowMs - 100,
      responseEndMs: nowMs,
      rateRemaining: 20,
    });
    expect(healthyRateState.backoffMs).toBe(POLL_BASE_MS);

    expect(
      computeErrorBackoffMs({ failureCount: 1, rateRemaining: 10, jitterFactor: 0 }),
    ).toBe(RATE_LIMIT_BACKOFF_MS);
  });

  it('retries every 60 s in frozen staleness tier', () => {
    expect(computeErrorBackoffMs({ failureCount: 1, status: 'frozen', jitterFactor: 0 })).toBe(
      FROZEN_RETRY_MS,
    );
  });

  it('computes resume poll delay enforcing >= 5 s in healthy state and respecting active backoff', () => {
    expect(computeResumePollDelayMs(null, 10_000)).toBe(0);
    expect(computeResumePollDelayMs(10_000, 15_000, POLL_BASE_MS)).toBe(0);
    expect(computeResumePollDelayMs(10_000, 18_000, POLL_BASE_MS)).toBe(0);
    expect(computeResumePollDelayMs(10_000, 12_000, POLL_BASE_MS)).toBe(3_000);

    // Rate-limit / frozen 60 s backoff is respected on resume rather than polling after 5 s
    expect(computeResumePollDelayMs(10_000, 16_000, RATE_LIMIT_BACKOFF_MS)).toBe(54_000);
    expect(computeResumePollDelayMs(10_000, 16_000, FROZEN_RETRY_MS)).toBe(54_000);
    expect(computeResumePollDelayMs(10_000, 70_000, RATE_LIMIT_BACKOFF_MS)).toBe(0);

    // HTTP 429 Retry-After > 60 s is also respected on resume
    const after429 = reduce(createInitialLiveState(), {
      type: 'error',
      nowMs: 10_000,
      httpStatus: 429,
      retryAfterMs: 90_000,
    });
    expect(after429.backoffMs).toBe(90_000);
    expect(
      computeResumePollDelayMs(after429.lastPollCompletedAt, 20_000, after429.backoffMs),
    ).toBe(80_000);
    expect(
      computeResumePollDelayMs(after429.lastPollCompletedAt, 100_000, after429.backoffMs),
    ).toBe(0);
  });
});

describe('stale-response discard', () => {
  it('discards incoming fixes whose timestamp <= current fix timestamp', () => {
    const nowMs = FIX_BASE_TS * 1000;
    let state = reduce(createInitialLiveState(), {
      type: 'hydrate',
      tle: SAMPLE_TLE,
      fix: null,
      nowMs,
    });

    const firstFix = makeFixAtPropagated(FIX_BASE_TS);
    state = reduce(state, {
      type: 'fix',
      fix: firstFix,
      requestStartMs: nowMs - 100,
      responseEndMs: nowMs,
    });
    const prevCorrection = state.correctionEcef;

    // Older timestamp
    const olderFix = makeFixAtPropagated(FIX_BASE_TS - 10, { velocityKmh: 99_999 });
    const afterOlder = reduce(state, {
      type: 'fix',
      fix: olderFix,
      requestStartMs: nowMs + 4_900,
      responseEndMs: nowMs + 5_000,
    });
    expect(afterOlder.fix).toBe(firstFix);
    expect(afterOlder.correctionEcef).toBe(prevCorrection);

    // Equal timestamp after already receiving a live fix this session -> discarded
    const sameFix = makeFixAtPropagated(FIX_BASE_TS, { velocityKmh: 88_888 });
    const afterSame = reduce(state, {
      type: 'fix',
      fix: sameFix,
      requestStartMs: nowMs + 9_900,
      responseEndMs: nowMs + 10_000,
    });
    expect(afterSame.fix).toBe(firstFix);
    expect(afterSame.correctionEcef).toBe(prevCorrection);
  });

  it('transitions hydrated fix to live on equal-timestamp response while discarding strictly older fixes', () => {
    const hydratedFix = makeFixAtPropagated(FIX_BASE_TS);
    const hydrated = reduce(createInitialLiveState(), {
      type: 'hydrate',
      tle: SAMPLE_TLE,
      fix: hydratedFix,
      nowMs: (FIX_BASE_TS + 2) * 1000,
    });
    expect(hydrated.status).toBe('lastKnown');
    expect(hydrated.hasLiveFixThisSession).toBe(false);

    // Strictly older fix is still discarded before live hydration
    const strictlyOlderFix = makeFixAtPropagated(FIX_BASE_TS - 1, { velocityKmh: 99_999 });
    const afterOlder = reduce(hydrated, {
      type: 'fix',
      fix: strictlyOlderFix,
      requestStartMs: (FIX_BASE_TS + 2) * 1000,
      responseEndMs: (FIX_BASE_TS + 2) * 1000 + 150,
    });
    expect(afterOlder.fix).toBe(hydratedFix);
    expect(afterOlder.hasLiveFixThisSession).toBe(false);
    expect(afterOlder.status).toBe('lastKnown');

    // Equal-timestamp fresh live response transitions hydrated state cleanly to `live`
    const equalTsLiveFix = makeFixAtPropagated(FIX_BASE_TS, {
      receivedAt: (FIX_BASE_TS + 3) * 1000,
    });
    const afterEqual = reduce(hydrated, {
      type: 'fix',
      fix: equalTsLiveFix,
      requestStartMs: (FIX_BASE_TS + 3) * 1000 - 100,
      responseEndMs: (FIX_BASE_TS + 3) * 1000,
    });
    expect(afterEqual.fix).toBe(equalTsLiveFix);
    expect(afterEqual.hasLiveFixThisSession).toBe(true);
    expect(afterEqual.status).toBe('live');

    // Subsequent duplicate equal-timestamp response once live is discarded
    const duplicateAfterLive = makeFixAtPropagated(FIX_BASE_TS, { velocityKmh: 77_777 });
    const afterDuplicate = reduce(afterEqual, {
      type: 'fix',
      fix: duplicateAfterLive,
      requestStartMs: (FIX_BASE_TS + 8) * 1000 - 100,
      responseEndMs: (FIX_BASE_TS + 8) * 1000,
    });
    expect(afterDuplicate.fix).toBe(equalTsLiveFix);
  });
});

describe('staleness tiers and reload hydration', () => {
  it('classifies all 4 staleness tiers with exact boundary thresholds', () => {
    const fix = makeFixAtPropagated(FIX_BASE_TS);

    expect(classifyStaleness(null, FIX_BASE_TS, false)).toBe('connecting');
    expect(classifyStaleness(fix, FIX_BASE_TS, true)).toBe('live');
    expect(classifyStaleness(fix, FIX_BASE_TS + 15, true)).toBe('live');
    expect(classifyStaleness(fix, FIX_BASE_TS + 15.1, true)).toBe('stale');
    expect(classifyStaleness(fix, FIX_BASE_TS + 120, true)).toBe('stale');
    expect(classifyStaleness(fix, FIX_BASE_TS + 120.1, true)).toBe('lastKnown');
    expect(classifyStaleness(fix, FIX_BASE_TS + 86_400, true)).toBe('lastKnown');
    expect(classifyStaleness(fix, FIX_BASE_TS + 86_400.1, true)).toBe('frozen');
  });

  it('paints hydrated fix as lastKnown before first new poll (or frozen if >24 h old)', () => {
    const recentFix = makeFixAtPropagated(FIX_BASE_TS);
    const hydratedRecent = reduce(createInitialLiveState(), {
      type: 'hydrate',
      tle: SAMPLE_TLE,
      fix: recentFix,
      nowMs: (FIX_BASE_TS + 3) * 1000, // only 3 s old, still lastKnown until fresh poll
    });
    expect(hydratedRecent.status).toBe('lastKnown');
    expect(hydratedRecent.hasLiveFixThisSession).toBe(false);
    expect(hydratedRecent.fix).toEqual(recentFix);

    // First fresh live poll lands -> transitions to `live`
    const freshFix = makeFixAtPropagated(FIX_BASE_TS + 5);
    const afterPoll = reduce(hydratedRecent, {
      type: 'fix',
      fix: freshFix,
      requestStartMs: (FIX_BASE_TS + 5) * 1000 - 100,
      responseEndMs: (FIX_BASE_TS + 5) * 1000,
    });
    expect(afterPoll.status).toBe('live');
    expect(afterPoll.hasLiveFixThisSession).toBe(true);

    // Hydrated fix older than 24 h -> frozen immediately with 60 s retry cadence
    const hydratedOld = reduce(createInitialLiveState(), {
      type: 'hydrate',
      tle: SAMPLE_TLE,
      fix: recentFix,
      nowMs: (FIX_BASE_TS + 86_401) * 1000,
    });
    expect(hydratedOld.status).toBe('frozen');
    expect(hydratedOld.backoffMs).toBe(FROZEN_RETRY_MS);
  });

  it('transitions across live -> stale -> lastKnown -> frozen on 1 Hz ticks and drops anchor in lastKnown', () => {
    const startMs = FIX_BASE_TS * 1000;
    let state = reduce(createInitialLiveState(), {
      type: 'hydrate',
      tle: SAMPLE_TLE,
      fix: null,
      nowMs: startMs,
    });

    const fix = makeFixAtPropagated(FIX_BASE_TS, { altKm: 422 });
    state = reduce(state, {
      type: 'fix',
      fix,
      requestStartMs: startMs - 100,
      responseEndMs: startMs,
    });
    expect(state.status).toBe('live');
    expect(state.correctionEcef).not.toBeNull();

    state = reduce(state, { type: 'tick', nowMs: startMs + 18_000 });
    expect(state.status).toBe('stale');
    expect(state.correctionEcef).not.toBeNull();

    state = reduce(state, { type: 'tick', nowMs: startMs + 125_000 });
    expect(state.status).toBe('lastKnown');
    expect(state.correctionEcef).toBeNull();
    expect(state.correctionBlend).toBeNull();

    state = reduce(state, { type: 'tick', nowMs: startMs + 86_405_000 });
    expect(state.status).toBe('frozen');
    expect(state.backoffMs).toBe(FROZEN_RETRY_MS);
  });

  it('handles visibility, online, tle, and home events cleanly', () => {
    const nowMs = FIX_BASE_TS * 1000;
    let state = createInitialLiveState();

    state = reduce(state, { type: 'visibility', hidden: true, nowMs });
    expect(state.hidden).toBe(true);

    state = reduce(state, { type: 'online', online: false, nowMs });
    expect(state.online).toBe(false);

    state = reduce(state, {
      type: 'home',
      home: { name: 'London', lat: 51.5074, lon: -0.1278 },
    });
    expect(state.home).toEqual({ name: 'London', lat: 51.5074, lon: -0.1278 });

    state = reduce(state, { type: 'tle', tle: SAMPLE_TLE, nowMs });
    expect(state.tle).toEqual(SAMPLE_TLE);
    expect(state.satrec).not.toBeNull();
    expect(state.buffer).not.toBeNull();
  });
});
