import type { EcefKm, GeodeticPoint } from '../lib/propagate';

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

/** Authoritative live fix from wheretheiss.at (persisted under `iss.fix.v1` in Ticket #17). */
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
