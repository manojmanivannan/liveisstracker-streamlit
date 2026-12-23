import type { CompassPoint } from '../lib/geo';

/** Minimal TLE shape required for deterministic client-side pass prediction. */
export interface PassTleInput {
  readonly line1: string;
  readonly line2: string;
  /** UTC ISO string of the TLE epoch (from line 1 columns 19–32). */
  readonly epoch: string;
}

/** Observer geodetic surface coordinates (degrees, sea-level elevation). */
export interface PassObserver {
  readonly lat: number;
  readonly lon: number;
}

/** Visibility outcome for a geometric pass above the elevation threshold. */
export type PassVisibilityReason =
  | 'visible'
  | 'daylight'
  | 'eclipsed'
  | 'below_horizon';

/**
 * Predicted ISS pass over an observer.
 * Carries both displayed UI fields and hidden metadata specified in SPEC.md §6.
 */
export interface Pass {
  readonly riseTime: Date;
  readonly riseIso: string;
  readonly peakTime: Date;
  readonly peakIso: string;
  readonly setTime: Date;
  readonly setIso: string;
  readonly durationSec: number;
  readonly maxElevationDeg: number;
  readonly riseAzimuthDeg: number;
  readonly peakAzimuthDeg: number;
  readonly setAzimuthDeg: number;
  readonly riseCompass: CompassPoint;
  readonly visibleWindowStartIso: string | null;
  readonly visibleWindowEndIso: string | null;
  readonly visible: boolean;
  readonly reason: PassVisibilityReason;
}

/** Options for pure pass search (`findPasses`). Clock `from` is always injected. */
export interface FindPassesOptions {
  readonly tle: PassTleInput;
  readonly observer: PassObserver;
  /** Start of search window (injected — never calls `Date.now()`). */
  readonly from: Date;
  /** Search horizon in days (default: 5). */
  readonly horizonDays?: number;
  /** Minimum elevation threshold in degrees (default: 10). */
  readonly minElevationDeg?: number;
  /** Maximum number of returned passes (default: 10). */
  readonly maxPasses?: number;
  /**
   * When `true` (default), returns only visible passes (capped at `maxPasses`).
   * When `false`, returns all geometric passes >= `minElevationDeg` with `visible` and `reason` populated.
   */
  readonly visibleOnly?: boolean;
}
