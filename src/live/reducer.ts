import {
  buildRingBuffer,
  createSatrec,
  geodeticToEcef,
  propagateEcef,
  type EcefKm,
  type RingBuffer,
  type SatRec,
} from '../lib/propagate';
import { getBlendFactor } from '../lib/reducedMotion';
import type {
  CorrectionBlend,
  LiveFix,
  LiveIssEvent,
  LiveIssState,
  LiveStatus,
} from './types';

export const POLL_BASE_MS = 5_000;
export const POLL_MAX_MS = 60_000;
export const BACKOFF_SEQUENCE_MS = [5_000, 10_000, 20_000, 40_000, 60_000] as const;
export const BACKOFF_JITTER_RATIO = 0.2;
export const RATE_LIMIT_LOW_THRESHOLD = 20;
export const RATE_LIMIT_BACKOFF_MS = 60_000;
export const FROZEN_RETRY_MS = 60_000;

export const CLOCK_OFFSET_MAX_SEC = 300;
export const CORRECTION_SNAP_THRESHOLD_KM = 30;
export const CORRECTION_BLEND_DURATION_MS = 1_000;

export const STALENESS_LIVE_MAX_SEC = 15;
export const STALENESS_STALE_MAX_SEC = 120;
export const STALENESS_LAST_KNOWN_MAX_SEC = 86_400;

const ZERO_ECEF: EcefKm = { x: 0, y: 0, z: 0 };

export interface CorrectionUpdate {
  readonly mode: 'snap' | 'blend';
  readonly deltaKm: number;
  readonly correctionEcef: EcefKm;
  readonly blend: CorrectionBlend | null;
}

export function createInitialLiveState(options?: {
  hidden?: boolean;
  online?: boolean;
}): LiveIssState {
  return {
    tle: null,
    satrec: null,
    fix: null,
    hasLiveFixThisSession: false,
    clockOffsetSec: 0,
    correctionEcef: null,
    correctionBlend: null,
    status: 'connecting',
    backoffMs: POLL_BASE_MS,
    failureCount: 0,
    rateRemaining: null,
    home: null,
    buffer: null,
    hidden: options?.hidden ?? false,
    online: options?.online ?? true,
    lastPollCompletedAt: null,
  };
}

/** Euclidean distance in kilometres between two ECEF points/vectors. */
export function ecefDistanceKm(a: EcefKm, b: EcefKm): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * Compute the additive ECEF correction `fix(ts) - SGP4(ts)` at a live fix's timestamp.
 * Returns `null` if SGP4 propagation fails at that instant.
 */
export function computeFixCorrection(satrec: SatRec, fix: LiveFix): EcefKm | null {
  const propagated = propagateEcef(satrec, new Date(fix.timestamp * 1000));
  if (!propagated) return null;

  const fixEcef = geodeticToEcef({ lat: fix.lat, lon: fix.lon, altKm: fix.altKm });
  return {
    x: fixEcef.x - propagated.ecef.x,
    y: fixEcef.y - propagated.ecef.y,
    z: fixEcef.z - propagated.ecef.z,
  };
}

/**
 * Apply the SPEC §4 correction rule:
 * - If `|corrNew - corrOld| > 30 km` (or `reducedMotion` is enabled): **snap** immediately.
 * - If `|corrNew - corrOld| <= 30 km` (boundary inclusive): **blend/lerp** over 1 s.
 */
export function computeCorrectionUpdate(
  prevCorrection: EcefKm | null,
  nextCorrection: EcefKm,
  nowMs: number,
  reducedMotion = false,
): CorrectionUpdate {
  const from = prevCorrection ?? ZERO_ECEF;
  const deltaKm = ecefDistanceKm(nextCorrection, from);

  if (reducedMotion || deltaKm > CORRECTION_SNAP_THRESHOLD_KM) {
    return {
      mode: 'snap',
      deltaKm,
      correctionEcef: nextCorrection,
      blend: null,
    };
  }

  return {
    mode: 'blend',
    deltaKm,
    correctionEcef: nextCorrection,
    blend: {
      from,
      to: nextCorrection,
      startMs: nowMs,
      durationMs: CORRECTION_BLEND_DURATION_MS,
    },
  };
}

/** Linearly interpolate an active correction blend at `nowMs` (clamped to `[0, 1]`). */
export function interpolateCorrection(
  blend: CorrectionBlend | null,
  nowMs: number,
  reducedMotion = false,
): EcefKm | null {
  if (!blend) return null;

  const progress = getBlendFactor(nowMs - blend.startMs, blend.durationMs, reducedMotion);
  if (progress <= 0) return blend.from;
  if (progress >= 1) return blend.to;

  return {
    x: blend.from.x + (blend.to.x - blend.from.x) * progress,
    y: blend.from.y + (blend.to.y - blend.from.y) * progress,
    z: blend.from.z + (blend.to.z - blend.from.z) * progress,
  };
}

/** Resolve the effective ECEF correction at `nowMs`, accounting for any active blend. */
export function resolveActiveCorrection(
  correctionEcef: EcefKm | null,
  blend: CorrectionBlend | null,
  nowMs: number,
): EcefKm | null {
  if (blend) {
    return interpolateCorrection(blend, nowMs);
  }
  return correctionEcef;
}

/**
 * Compute server-to-client clock offset `fix.timestamp - midpoint(requestStart, responseEnd)`.
 * Accepted only when `|offset| <= 300 s`; otherwise keeps `previousOffsetSec`.
 */
export function computeClockOffsetSec(
  fixTimestampSec: number,
  requestStartMs: number,
  responseEndMs: number,
  previousOffsetSec: number,
): number {
  const midpointSec = (requestStartMs + responseEndMs) / 2000;
  const candidate = fixTimestampSec - midpointSec;
  if (!Number.isFinite(candidate) || Math.abs(candidate) > CLOCK_OFFSET_MAX_SEC) {
    return previousOffsetSec;
  }
  return candidate;
}

/** Estimated server time in Unix seconds: `nowMs / 1000 + clockOffsetSec`. */
export function getServerNowSec(nowMs: number, clockOffsetSec: number): number {
  return nowMs / 1000 + clockOffsetSec;
}

/**
 * Classify live-fix freshness into the SPEC §4 staleness tiers:
 * - No fix: `'connecting'`
 * - Age > 24 h: `'frozen'`
 * - Hydrated fix before first fresh poll this session: `'lastKnown'`
 * - Age <= 15 s: `'live'`
 * - 15 s < Age <= 120 s: `'stale'`
 * - 120 s < Age <= 24 h: `'lastKnown'`
 */
export function classifyStaleness(
  fix: LiveFix | null,
  serverNowSec: number,
  hasLiveFixThisSession = true,
): LiveStatus {
  if (!fix) return 'connecting';

  const ageSec = Math.max(0, serverNowSec - fix.timestamp);
  if (ageSec > STALENESS_LAST_KNOWN_MAX_SEC) {
    return 'frozen';
  }
  if (!hasLiveFixThisSession) {
    return 'lastKnown';
  }
  if (ageSec <= STALENESS_LIVE_MAX_SEC) {
    return 'live';
  }
  if (ageSec <= STALENESS_STALE_MAX_SEC) {
    return 'stale';
  }
  return 'lastKnown';
}

/** Compute the next poll delay (ms) after a successful HTTP 200 response. */
export function computeSuccessPollDelayMs(params: {
  rateRemaining?: number | null;
  status: LiveStatus;
}): number {
  if (params.status === 'frozen') {
    return FROZEN_RETRY_MS;
  }
  if (
    params.rateRemaining !== null &&
    params.rateRemaining !== undefined &&
    params.rateRemaining < RATE_LIMIT_LOW_THRESHOLD
  ) {
    return RATE_LIMIT_BACKOFF_MS;
  }
  return POLL_BASE_MS;
}

/**
 * Compute the next poll delay (ms) after a failed request:
 * - Consecutive failures: `5 → 10 → 20 → 40 → 60 s` with ±20% jitter, never below 5,000 ms.
 * - HTTP 429 or `Retry-After`: straight to `max(60_000, retryAfterMs)`.
 * - `X-Rate-Limit-Remaining < 20`: at least 60,000 ms.
 * - `frozen` staleness tier: at least 60,000 ms.
 *
 * `jitterFactor` is in `[-1, 1]` (default random in `[-1, 1]`).
 */
export function computeErrorBackoffMs(params: {
  failureCount: number;
  httpStatus?: number;
  retryAfterMs?: number | null;
  rateRemaining?: number | null;
  status?: LiveStatus;
  jitterFactor?: number;
}): number {
  const stepIndex = Math.min(
    Math.max(0, params.failureCount - 1),
    BACKOFF_SEQUENCE_MS.length - 1,
  );
  const baseMs = BACKOFF_SEQUENCE_MS[stepIndex];
  const rawJitter = params.jitterFactor ?? Math.random() * 2 - 1;
  const clampedJitter = Math.max(-1, Math.min(1, rawJitter));
  let delayMs = Math.max(
    POLL_BASE_MS,
    Math.round(baseMs * (1 + clampedJitter * BACKOFF_JITTER_RATIO)),
  );

  const hasRetryAfter =
    params.retryAfterMs !== null &&
    params.retryAfterMs !== undefined &&
    Number.isFinite(params.retryAfterMs) &&
    params.retryAfterMs > 0;

  if (params.httpStatus === 429 || hasRetryAfter) {
    delayMs = Math.max(POLL_MAX_MS, params.retryAfterMs ?? 0);
  }

  if (
    params.rateRemaining !== null &&
    params.rateRemaining !== undefined &&
    params.rateRemaining < RATE_LIMIT_LOW_THRESHOLD
  ) {
    delayMs = Math.max(delayMs, RATE_LIMIT_BACKOFF_MS);
  }

  if (params.status === 'frozen') {
    delayMs = Math.max(delayMs, FROZEN_RETRY_MS);
  }

  return delayMs;
}

/**
 * Compute delay (ms) before polling after returning to foreground or regaining connectivity.
 * Polls immediately (`0 ms`) when at least `max(POLL_BASE_MS, minDelayMs)` have elapsed
 * since the last poll activity; otherwise waits for the remainder of that window so active
 * 429, rate-limit, or `frozen` backoff is respected.
 */
export function computeResumePollDelayMs(
  lastPollActivityAtMs: number | null,
  nowMs: number,
  minDelayMs = POLL_BASE_MS,
): number {
  if (lastPollActivityAtMs === null) return 0;
  const requiredDelayMs = Number.isFinite(minDelayMs)
    ? Math.max(POLL_BASE_MS, minDelayMs)
    : POLL_BASE_MS;
  const elapsedMs = nowMs - lastPollActivityAtMs;
  if (elapsedMs >= requiredDelayMs) return 0;
  return Math.max(0, requiredDelayMs - elapsedMs);
}

function applyStalenessTick(state: LiveIssState, nowMs: number): LiveIssState {
  const serverNowSec = getServerNowSec(nowMs, state.clockOffsetSec);
  const nextStatus = classifyStaleness(state.fix, serverNowSec, state.hasLiveFixThisSession);
  const unanchored = nextStatus === 'lastKnown' || nextStatus === 'frozen';

  const nextCorrectionEcef = unanchored ? null : state.correctionEcef;
  const nextCorrectionBlend = unanchored
    ? null
    : state.correctionBlend && nowMs >= state.correctionBlend.startMs + state.correctionBlend.durationMs
      ? null
      : state.correctionBlend;
  const nextBackoffMs =
    nextStatus === 'frozen' ? Math.max(state.backoffMs, FROZEN_RETRY_MS) : state.backoffMs;

  if (
    nextStatus === state.status &&
    nextCorrectionEcef === state.correctionEcef &&
    nextCorrectionBlend === state.correctionBlend &&
    nextBackoffMs === state.backoffMs
  ) {
    return state;
  }

  return {
    ...state,
    status: nextStatus,
    correctionEcef: nextCorrectionEcef,
    correctionBlend: nextCorrectionBlend,
    backoffMs: nextBackoffMs,
  };
}

/** Pure state reducer for the live ISS tracking loop (`SPEC.md` §4). */
export function reduce(state: LiveIssState, event: LiveIssEvent): LiveIssState {
  switch (event.type) {
    case 'hydrate': {
      const satrec = event.tle ? createSatrec(event.tle.line1, event.tle.line2) : null;
      const nowSec = event.nowMs / 1000;
      const buffer = satrec ? buildRingBuffer(satrec, nowSec) : null;
      const status = classifyStaleness(event.fix, nowSec, false);

      return {
        ...state,
        tle: event.tle,
        satrec,
        fix: event.fix,
        hasLiveFixThisSession: false,
        clockOffsetSec: 0,
        correctionEcef: null,
        correctionBlend: null,
        status,
        backoffMs: status === 'frozen' ? FROZEN_RETRY_MS : POLL_BASE_MS,
        failureCount: 0,
        home: event.home !== undefined ? event.home : state.home,
        buffer,
      };
    }

    case 'tick': {
      return applyStalenessTick(state, event.nowMs);
    }

    case 'fix': {
      const nextRateRemaining =
        event.rateRemaining !== undefined ? event.rateRemaining : state.rateRemaining;

      // Discard strictly older fixes always, and equal-timestamp duplicates once live this session.
      // An equal-timestamp live response after hydration still transitions cleanly to `live`.
      if (
        state.fix !== null &&
        (event.fix.timestamp < state.fix.timestamp ||
          (state.hasLiveFixThisSession && event.fix.timestamp === state.fix.timestamp))
      ) {
        const refreshed = applyStalenessTick(state, event.responseEndMs);
        const backoffMs = computeSuccessPollDelayMs({
          rateRemaining: nextRateRemaining,
          status: refreshed.status,
        });
        return {
          ...refreshed,
          rateRemaining: nextRateRemaining,
          backoffMs,
          failureCount: 0,
          lastPollCompletedAt: event.responseEndMs,
        };
      }

      const clockOffsetSec = computeClockOffsetSec(
        event.fix.timestamp,
        event.requestStartMs,
        event.responseEndMs,
        state.clockOffsetSec,
      );
      const serverNowSec = getServerNowSec(event.responseEndMs, clockOffsetSec);
      const status = classifyStaleness(event.fix, serverNowSec, true);

      let correctionEcef = state.correctionEcef;
      let correctionBlend = state.correctionBlend;
      let buffer: RingBuffer | null = state.buffer;

      if (state.satrec) {
        buffer = buildRingBuffer(state.satrec, serverNowSec);
        if (status === 'lastKnown' || status === 'frozen') {
          correctionEcef = null;
          correctionBlend = null;
        } else {
          const corrNew = computeFixCorrection(state.satrec, event.fix);
          if (corrNew) {
            const activePrev = resolveActiveCorrection(
              state.correctionEcef,
              state.correctionBlend,
              event.responseEndMs,
            );
            const update = computeCorrectionUpdate(
              activePrev,
              corrNew,
              event.responseEndMs,
              event.reducedMotion ?? false,
            );
            correctionEcef = update.correctionEcef;
            correctionBlend = update.blend;
          }
        }
      }

      const backoffMs = computeSuccessPollDelayMs({
        rateRemaining: nextRateRemaining,
        status,
      });

      return {
        ...state,
        fix: event.fix,
        hasLiveFixThisSession: true,
        clockOffsetSec,
        correctionEcef,
        correctionBlend,
        status,
        backoffMs,
        failureCount: 0,
        rateRemaining: nextRateRemaining,
        buffer,
        lastPollCompletedAt: event.responseEndMs,
      };
    }

    case 'tle': {
      const satrec = createSatrec(event.tle.line1, event.tle.line2);
      const serverNowSec = getServerNowSec(event.nowMs, state.clockOffsetSec);
      const buffer = buildRingBuffer(satrec, serverNowSec);

      let correctionEcef: EcefKm | null = null;
      let correctionBlend: CorrectionBlend | null = null;

      if (
        state.fix &&
        state.hasLiveFixThisSession &&
        state.status !== 'lastKnown' &&
        state.status !== 'frozen'
      ) {
        const corrNew = computeFixCorrection(satrec, state.fix);
        if (corrNew) {
          const activePrev = resolveActiveCorrection(
            state.correctionEcef,
            state.correctionBlend,
            event.nowMs,
          );
          if (activePrev) {
            const update = computeCorrectionUpdate(
              activePrev,
              corrNew,
              event.nowMs,
              Boolean(event.reducedMotion),
            );
            correctionEcef = update.correctionEcef;
            correctionBlend = update.blend;
          } else {
            correctionEcef = corrNew;
            correctionBlend = null;
          }
        }
      }

      return {
        ...state,
        tle: event.tle,
        satrec,
        buffer,
        correctionEcef,
        correctionBlend,
      };
    }

    case 'error': {
      const failureCount = state.failureCount + 1;
      const serverNowSec = getServerNowSec(event.nowMs, state.clockOffsetSec);
      const nextStatus = classifyStaleness(state.fix, serverNowSec, state.hasLiveFixThisSession);
      const nextRateRemaining =
        event.rateRemaining !== undefined ? event.rateRemaining : state.rateRemaining;
      const backoffMs = computeErrorBackoffMs({
        failureCount,
        httpStatus: event.httpStatus,
        retryAfterMs: event.retryAfterMs,
        rateRemaining: nextRateRemaining,
        status: nextStatus,
        jitterFactor: event.jitterFactor,
      });
      const unanchored = nextStatus === 'lastKnown' || nextStatus === 'frozen';

      return {
        ...state,
        status: nextStatus,
        correctionEcef: unanchored ? null : state.correctionEcef,
        correctionBlend: unanchored ? null : state.correctionBlend,
        failureCount,
        backoffMs,
        rateRemaining: nextRateRemaining,
        lastPollCompletedAt: event.nowMs,
      };
    }

    case 'visibility': {
      const nextState: LiveIssState = { ...state, hidden: event.hidden };
      return event.hidden ? nextState : applyStalenessTick(nextState, event.nowMs);
    }

    case 'online': {
      const nextState: LiveIssState = { ...state, online: event.online };
      return event.online ? applyStalenessTick(nextState, event.nowMs) : nextState;
    }

    case 'home': {
      return {
        ...state,
        home: event.home,
      };
    }
  }
}
