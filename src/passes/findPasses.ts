import {
  degreesToRadians,
  ecfToLookAngles,
  eciToEcf,
  gstime,
  propagate,
  radiansToDegrees,
  twoline2satrec,
  type SatRec,
} from 'satellite.js';
import { bearingToCompass } from '../lib/geo';
import type { EciKm } from '../lib/propagate';
import { getSunEciKm, isSunlit } from '../lib/sunlight';
import type { FindPassesOptions, Pass, PassVisibilityReason } from './types';

const MS_PER_DAY = 86_400_000;
const COARSE_STEP_MS = 30_000;
const PASS_STEP_MS = 5_000;
const PEAK_REFINE_STEP_MS = 1_000;
const BISECT_PRECISION_MS = 1_000;
const MAX_PASS_DURATION_MS = 20 * 60 * 1_000;

/** Civil twilight cutoff: observer's Sun must be below -6° for a dark sky. */
export const DARK_SKY_SUN_ELEVATION_DEG = -6;
export const DEFAULT_HORIZON_DAYS = 5;
export const DEFAULT_MIN_ELEVATION_DEG = 10;
export const DEFAULT_MAX_PASSES = 10;

interface ObserverRadians {
  readonly latitude: number;
  readonly longitude: number;
  readonly height: number;
}

interface LookSample {
  readonly ms: number;
  readonly satEci: EciKm;
  readonly gmst: number;
  readonly elevationDeg: number;
  readonly azimuthDeg: number;
}

interface VisibilitySample {
  readonly ms: number;
  readonly darkSky: boolean;
  readonly sunlit: boolean;
  readonly visible: boolean;
}

function normalizeAzimuthDeg(deg: number): number {
  const normalized = ((deg % 360) + 360) % 360;
  return normalized === 360 || Object.is(normalized, -0) ? 0 : normalized;
}

function sampleLook(
  satrec: SatRec,
  observerGd: ObserverRadians,
  ms: number,
): LookSample | null {
  const date = new Date(ms);
  const pv = propagate(satrec, date);
  if (!pv || !pv.position) return null;

  const { x, y, z } = pv.position;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return null;
  }

  const satEci: EciKm = { x, y, z };
  const gmst = gstime(date);
  const satEcf = eciToEcf(satEci, gmst);
  const look = ecfToLookAngles(observerGd, satEcf);

  return {
    ms,
    satEci,
    gmst,
    elevationDeg: radiansToDegrees(look.elevation),
    azimuthDeg: normalizeAzimuthDeg(radiansToDegrees(look.azimuth)),
  };
}

function evaluateVisibilityAt(
  satrec: SatRec,
  observerGd: ObserverRadians,
  ms: number,
  minElevationDeg: number,
  precomputed?: LookSample | null,
): VisibilitySample | null {
  const look = precomputed ?? sampleLook(satrec, observerGd, ms);
  if (!look) return null;

  const sunEci = getSunEciKm(new Date(ms));
  const sunEcf = eciToEcf(sunEci, look.gmst);
  const sunLook = ecfToLookAngles(observerGd, sunEcf);
  const sunElevationDeg = radiansToDegrees(sunLook.elevation);

  const darkSky = sunElevationDeg < DARK_SKY_SUN_ELEVATION_DEG;
  const sunlit = isSunlit(look.satEci, sunEci);
  const visible = look.elevationDeg >= minElevationDeg && darkSky && sunlit;

  return { ms, darkSky, sunlit, visible };
}

/**
 * Bisect an elevation threshold crossing in `[loMs, hiMs]` to ~1 s precision.
 * When `rising` is `true`, `loMs` is below threshold and `hiMs` is >= threshold;
 * returns the earliest instant >= threshold.
 * When `rising` is `false`, `loMs` is >= threshold and `hiMs` is below threshold;
 * returns the latest instant >= threshold.
 */
function bisectElevationCrossing(
  satrec: SatRec,
  observerGd: ObserverRadians,
  loMs: number,
  hiMs: number,
  minElevationDeg: number,
  rising: boolean,
): number {
  let lo = loMs;
  let hi = hiMs;

  while (hi - lo > BISECT_PRECISION_MS) {
    const mid = Math.round((lo + hi) / 2);
    const sample = sampleLook(satrec, observerGd, mid);
    if (!sample) break;

    const above = sample.elevationDeg >= minElevationDeg;
    if (rising) {
      if (above) {
        hi = mid;
      } else {
        lo = mid;
      }
    } else {
      if (above) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
  }

  return rising ? hi : lo;
}

/**
 * Bisect a visibility state transition in `[loMs, hiMs]` to ~1 s precision.
 * When `becomingVisible` is `true`, `loMs` is not visible and `hiMs` is visible;
 * returns the earliest visible instant.
 * When `becomingVisible` is `false`, `loMs` is visible and `hiMs` is not visible;
 * returns the latest visible instant.
 */
function bisectVisibilityTransition(
  satrec: SatRec,
  observerGd: ObserverRadians,
  loMs: number,
  hiMs: number,
  minElevationDeg: number,
  becomingVisible: boolean,
): number {
  let lo = loMs;
  let hi = hiMs;

  while (hi - lo > BISECT_PRECISION_MS) {
    const mid = Math.round((lo + hi) / 2);
    const vis = evaluateVisibilityAt(satrec, observerGd, mid, minElevationDeg);
    if (!vis) break;

    if (becomingVisible) {
      if (vis.visible) {
        hi = mid;
      } else {
        lo = mid;
      }
    } else {
      if (vis.visible) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
  }

  return becomingVisible ? hi : lo;
}

function evaluatePassVisibility(
  satrec: SatRec,
  observerGd: ObserverRadians,
  riseMs: number,
  peakMs: number,
  setMs: number,
  minElevationDeg: number,
): {
  visible: boolean;
  reason: PassVisibilityReason;
  visibleWindowStartIso: string | null;
  visibleWindowEndIso: string | null;
} {
  // Build sorted sample timestamps across the pass, always including rise, peak, and set.
  const times: number[] = [];
  for (let t = riseMs; t < setMs; t += PASS_STEP_MS) {
    times.push(t);
  }
  times.push(setMs);
  if (peakMs > riseMs && peakMs < setMs && !times.includes(peakMs)) {
    times.push(peakMs);
    times.sort((a, b) => a - b);
  }

  let anyDark = false;
  let anySunlit = false;
  let peakDark = false;
  let visStartMs: number | null = null;
  let visEndMs: number | null = null;
  let prevSample: VisibilitySample | null = null;

  for (const t of times) {
    const cur = evaluateVisibilityAt(satrec, observerGd, t, minElevationDeg);
    if (!cur) continue;

    if (cur.darkSky) anyDark = true;
    if (cur.sunlit) anySunlit = true;
    if (t === peakMs) peakDark = cur.darkSky;

    if (cur.visible) {
      if (visStartMs === null) {
        visStartMs =
          prevSample && !prevSample.visible
            ? bisectVisibilityTransition(
                satrec,
                observerGd,
                prevSample.ms,
                cur.ms,
                minElevationDeg,
                true,
              )
            : cur.ms;
      }
      visEndMs = cur.ms;
    } else if (prevSample && prevSample.visible) {
      visEndMs = bisectVisibilityTransition(
        satrec,
        observerGd,
        prevSample.ms,
        cur.ms,
        minElevationDeg,
        false,
      );
    }

    prevSample = cur;
  }

  if (visStartMs !== null && visEndMs !== null) {
    return {
      visible: true,
      reason: 'visible',
      visibleWindowStartIso: new Date(visStartMs).toISOString(),
      visibleWindowEndIso: new Date(visEndMs).toISOString(),
    };
  }

  let reason: PassVisibilityReason;
  if (!anyDark) {
    reason = 'daylight';
  } else if (!anySunlit) {
    reason = 'eclipsed';
  } else {
    reason = peakDark ? 'eclipsed' : 'daylight';
  }

  return {
    visible: false,
    reason,
    visibleWindowStartIso: null,
    visibleWindowEndIso: null,
  };
}

/**
 * Pure client-side ISS pass search (no I/O, no `Date.now()`).
 *
 * Scans forward in 30 s steps for upward crossings of `minElevationDeg` (default 10°),
 * bisects rise/set crossings to ~1 s precision, refines peak elevation to ~1 s, and
 * checks all three visibility conditions (elevation >= threshold, observer Sun < -6°,
 * and cylindrical umbra `isSunlit`).
 */
export function findPasses(options: FindPassesOptions): Pass[] {
  const { tle, observer, from } = options;
  const horizonDays = options.horizonDays ?? DEFAULT_HORIZON_DAYS;
  const minElevationDeg = options.minElevationDeg ?? DEFAULT_MIN_ELEVATION_DEG;
  const maxPasses = options.maxPasses ?? DEFAULT_MAX_PASSES;
  const visibleOnly = options.visibleOnly ?? true;

  if (!Number.isFinite(from.getTime())) {
    throw new Error('Invalid start time for pass prediction');
  }
  if (
    !Number.isFinite(observer.lat) ||
    !Number.isFinite(observer.lon) ||
    observer.lat < -90 ||
    observer.lat > 90 ||
    observer.lon < -180 ||
    observer.lon > 180
  ) {
    throw new Error('Invalid observer coordinates for pass prediction');
  }
  if (!tle.line1 || !tle.line2) {
    throw new Error('Missing TLE lines for pass prediction');
  }

  const satrec = twoline2satrec(tle.line1, tle.line2);
  if (satrec.error !== 0) {
    throw new Error(`Invalid TLE for pass prediction (SGP4 error ${satrec.error})`);
  }

  if (horizonDays <= 0 || maxPasses <= 0 || minElevationDeg >= 90) {
    return [];
  }

  const observerGd: ObserverRadians = {
    latitude: degreesToRadians(observer.lat),
    longitude: degreesToRadians(observer.lon),
    height: 0,
  };

  const fromMs = from.getTime();
  const endMs = fromMs + horizonDays * MS_PER_DAY;
  const passes: Pass[] = [];

  let t = fromMs;
  let prev = sampleLook(satrec, observerGd, t);

  while (t < endMs) {
    const nextT = Math.min(t + COARSE_STEP_MS, endMs);
    const cur = sampleLook(satrec, observerGd, nextT);

    if (
      prev &&
      cur &&
      prev.elevationDeg < minElevationDeg &&
      cur.elevationDeg >= minElevationDeg
    ) {
      const riseMs = bisectElevationCrossing(
        satrec,
        observerGd,
        t,
        nextT,
        minElevationDeg,
        true,
      );
      const riseSample = sampleLook(satrec, observerGd, riseMs) ?? cur;

      // Step through the pass in 5 s increments to track coarse peak and detect set crossing.
      let coarsePeak = riseSample;
      let prevInPassT = riseMs;
      let passT = riseMs + PASS_STEP_MS;
      let setMs = riseMs;
      const maxSetLimit = Math.min(riseMs + MAX_PASS_DURATION_MS, endMs + MAX_PASS_DURATION_MS);

      while (passT <= maxSetLimit) {
        const s = sampleLook(satrec, observerGd, passT);
        if (!s) {
          setMs = prevInPassT;
          break;
        }
        if (s.elevationDeg < minElevationDeg) {
          setMs = bisectElevationCrossing(
            satrec,
            observerGd,
            prevInPassT,
            passT,
            minElevationDeg,
            false,
          );
          break;
        }
        if (s.elevationDeg > coarsePeak.elevationDeg) {
          coarsePeak = s;
        }
        prevInPassT = passT;
        passT += PASS_STEP_MS;
        setMs = prevInPassT;
      }

      if (setMs < riseMs) {
        setMs = riseMs;
      }

      // Refine peak to 1 s precision within [coarsePeak - 5 s, coarsePeak + 5 s], clamped to [riseMs, setMs].
      const refineStart = Math.max(riseMs, coarsePeak.ms - PASS_STEP_MS);
      const refineEnd = Math.min(setMs, coarsePeak.ms + PASS_STEP_MS);
      let peakSample = coarsePeak;
      if (peakSample.ms < riseMs || peakSample.ms > setMs) {
        peakSample = riseSample;
      }

      for (let rt = refineStart; rt <= refineEnd; rt += PEAK_REFINE_STEP_MS) {
        const s = sampleLook(satrec, observerGd, rt);
        if (s && s.elevationDeg > peakSample.elevationDeg) {
          peakSample = s;
        }
      }

      const setSample = sampleLook(satrec, observerGd, setMs) ?? riseSample;
      const visibility = evaluatePassVisibility(
        satrec,
        observerGd,
        riseMs,
        peakSample.ms,
        setMs,
        minElevationDeg,
      );

      const riseTime = new Date(riseMs);
      const peakTime = new Date(peakSample.ms);
      const setTime = new Date(setMs);

      const pass: Pass = {
        riseTime,
        riseIso: riseTime.toISOString(),
        peakTime,
        peakIso: peakTime.toISOString(),
        setTime,
        setIso: setTime.toISOString(),
        durationSec: Math.max(0, Math.round((setMs - riseMs) / 1000)),
        maxElevationDeg: peakSample.elevationDeg,
        riseAzimuthDeg: riseSample.azimuthDeg,
        peakAzimuthDeg: peakSample.azimuthDeg,
        setAzimuthDeg: setSample.azimuthDeg,
        riseCompass: bearingToCompass(riseSample.azimuthDeg),
        visibleWindowStartIso: visibility.visibleWindowStartIso,
        visibleWindowEndIso: visibility.visibleWindowEndIso,
        visible: visibility.visible,
        reason: visibility.reason,
      };

      if (!visibleOnly || pass.visible) {
        passes.push(pass);
        if (passes.length >= maxPasses) {
          break;
        }
      }

      // Advance past the set crossing so the same pass is never detected twice.
      t = setMs + BISECT_PRECISION_MS;
      prev = sampleLook(satrec, observerGd, t);
      continue;
    }

    t = nextT;
    prev = cur;
  }

  return passes;
}
