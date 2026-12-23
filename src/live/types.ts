import type { EcefKm, GeodeticPoint, RingBuffer, SatRec } from '../lib/propagate';

/** Cached two-line element set persisted in `localStorage` under `iss.tle.v1`. */
export interface StoredTle {
  readonly line1: string;
  readonly line2: string;
  /** UTC ISO string of the TLE epoch (from line 1 columns 19–32). */
  readonly epoch: string;
  /** Epoch milliseconds when the app downloaded this TLE. */
  readonly fetchedAt: number;
}

/** Staleness tiers defined in GLOSSARY.md / SPEC.md §4. */
export type StalenessTier = 'live' | 'stale' | 'lastKnown' | 'frozen';

/** Connection / staleness status displayed in the HUD and tracked in the live reducer. */
export type LiveStatus = 'connecting' | StalenessTier;

/** Authoritative live fix from wheretheiss.at (persisted under `iss.fix.v1`). */
export interface LiveFix {
  readonly lat: number;
  readonly lon: number;
  readonly altKm: number;
  readonly velocityKmh: number;
  readonly visibility: 'daylight' | 'eclipsed';
  /** Server Unix timestamp in seconds. */
  readonly timestamp: number;
  /** Client epoch milliseconds when the fix arrived. */
  readonly receivedAt: number;
  readonly solarLat?: number;
  readonly solarLon?: number;
}

/** Persisted home city (`iss.home.v1`). */
export interface HomeCity {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
}

/** Active 1-second linear interpolation between previous and new ECEF corrections. */
export interface CorrectionBlend {
  readonly from: EcefKm;
  readonly to: EcefKm;
  /** Client epoch milliseconds when the blend started. */
  readonly startMs: number;
  /** Blend duration in milliseconds (1000 ms). */
  readonly durationMs: number;
}

/** Pure state managed by `reduce(state, event)` in `src/live/reducer.ts`. */
export interface LiveIssState {
  readonly tle: StoredTle | null;
  readonly satrec: SatRec | null;
  readonly fix: LiveFix | null;
  /** False for fixes hydrated from storage before the first live poll succeeds this session. */
  readonly hasLiveFixThisSession: boolean;
  readonly clockOffsetSec: number;
  readonly correctionEcef: EcefKm | null;
  readonly correctionBlend: CorrectionBlend | null;
  readonly status: LiveStatus;
  readonly backoffMs: number;
  readonly failureCount: number;
  readonly rateRemaining: number | null;
  readonly home: HomeCity | null;
  readonly buffer: RingBuffer | null;
  readonly hidden: boolean;
  readonly online: boolean;
  readonly lastPollCompletedAt: number | null;
}

/** Events processed by the pure live-data reducer (`SPEC.md` §4). */
export type LiveIssEvent =
  | {
      readonly type: 'hydrate';
      readonly tle: StoredTle | null;
      readonly fix: LiveFix | null;
      readonly home?: HomeCity | null;
      readonly nowMs: number;
    }
  | {
      readonly type: 'tick';
      readonly nowMs: number;
    }
  | {
      readonly type: 'fix';
      readonly fix: LiveFix;
      readonly requestStartMs: number;
      readonly responseEndMs: number;
      readonly rateRemaining?: number | null;
      readonly reducedMotion?: boolean;
    }
  | {
      readonly type: 'tle';
      readonly tle: StoredTle;
      readonly nowMs: number;
      readonly reducedMotion?: boolean;
    }
  | {
      readonly type: 'error';
      readonly nowMs: number;
      readonly httpStatus?: number;
      readonly retryAfterMs?: number | null;
      readonly rateRemaining?: number | null;
      /** Optional deterministic jitter factor in `[-1, 1]` for ±20% jitter. */
      readonly jitterFactor?: number;
    }
  | {
      readonly type: 'visibility';
      readonly hidden: boolean;
      readonly nowMs: number;
    }
  | {
      readonly type: 'online';
      readonly online: boolean;
      readonly nowMs: number;
    }
  | {
      readonly type: 'home';
      readonly home: HomeCity | null;
    };

/**
 * Per-frame interpolated ISS position returned to the globe rAF loop.
 * Computed from the 601-sample ECEF ring buffer (+ optional additive ECEF correction).
 */
export interface IssPositionSample {
  readonly lat: number;
  readonly lon: number;
  readonly altKm: number;
  readonly ecef: EcefKm;
  /** Propagated geodetic position ~1 s ahead along the orbit for heading orientation. */
  readonly ahead: GeodeticPoint | null;
}
