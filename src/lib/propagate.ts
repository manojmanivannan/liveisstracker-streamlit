import {
  degreesLat,
  degreesLong,
  degreesToRadians,
  eciToEcf,
  eciToGeodetic,
  geodeticToEcf,
  gstime,
  propagate,
  twoline2satrec,
  type SatRec,
} from 'satellite.js';

export type { SatRec };

/** Cartesian position in Earth-Centered, Earth-Fixed coordinates (kilometres). */
export interface EcefKm {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Cartesian position in Earth-Centered Inertial coordinates (kilometres). */
export interface EciKm {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Geodetic WGS84 coordinates in degrees and kilometres above the ellipsoid. */
export interface GeodeticPoint {
  readonly lat: number;
  readonly lon: number;
  readonly altKm: number;
}

/** Parsed two-line element set with UTC epoch extracted from line 1. */
export interface ParsedTle {
  readonly line1: string;
  readonly line2: string;
  readonly epoch: string;
  readonly epochMs: number;
}

/** Single-instant SGP4 propagation result in ECI, ECEF, and WGS84 geodetic frames. */
export interface PropagatedState {
  readonly ecef: EcefKm;
  readonly geodetic: GeodeticPoint;
  readonly eci: EciKm;
}

/**
 * 601-sample ECEF ring buffer spanning ±5 minutes at 1 Hz (~14 KB of typed arrays).
 * Interpolated linearly at 60 fps between adjacent 1 Hz samples (~1 m chord error).
 */
export interface RingBuffer {
  readonly satrec: SatRec;
  readonly startSec: number;
  readonly stepSec: number;
  readonly count: number;
  readonly xs: Float64Array;
  readonly ys: Float64Array;
  readonly zs: Float64Array;
  readonly valid: Uint8Array;
}

export interface RingBufferSample {
  readonly lat: number;
  readonly lon: number;
  readonly altKm: number;
  readonly ecef: EcefKm;
  readonly forwardEcef: EcefKm | null;
}

/** Point on the ±45 min propagated ground track, shaped for `react-globe.gl` `pathsData`. */
export interface GroundTrackSample {
  readonly lat: number;
  readonly lng: number;
}

// WGS84 ellipsoid parameters matching satellite.js (`geodeticToEcf` / `eciToGeodetic`).
const WGS84_A_KM = 6378.137;
const WGS84_B_KM = 6356.7523142;
const WGS84_F = (WGS84_A_KM - WGS84_B_KM) / WGS84_A_KM;
const WGS84_E2 = 2 * WGS84_F - WGS84_F * WGS84_F;

const MS_PER_DAY = 86_400_000;

export const RING_BUFFER_HALF_SPAN_SEC = 300;
export const RING_BUFFER_STEP_SEC = 1;
export const RING_BUFFER_SAMPLE_COUNT =
  (RING_BUFFER_HALF_SPAN_SEC * 2) / RING_BUFFER_STEP_SEC + 1; // 601

export const GROUND_TRACK_HALF_SPAN_MIN = 45;
export const GROUND_TRACK_STEP_MIN = 2;

/**
 * Extract the UTC epoch timestamp from TLE line 1 (columns 19–32: YYDDD.DDDDDDDD).
 */
export function parseTleEpoch(line1: string): { epoch: string; epochMs: number } | null {
  if (line1.length < 32) return null;
  const yyStr = line1.slice(18, 20).trim();
  const doyStr = line1.slice(20, 32).trim();
  if (!/^\d{2}$/.test(yyStr) || !/^\d{1,3}(?:\.\d+)?$/.test(doyStr)) {
    return null;
  }

  const yy = Number.parseInt(yyStr, 10);
  const doy = Number.parseFloat(doyStr);
  if (!Number.isFinite(yy) || !Number.isFinite(doy) || doy < 1 || doy >= 367) {
    return null;
  }

  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  const epochMs = Math.round(Date.UTC(year, 0, 1) + (doy - 1) * MS_PER_DAY);
  if (!Number.isFinite(epochMs)) return null;

  return {
    epoch: new Date(epochMs).toISOString(),
    epochMs,
  };
}

/**
 * Parse raw 2-line or 3-line CelesTrak TLE text and validate that SGP4 accepts it.
 */
export function parseTleText(text: string): ParsedTle | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  let line1: string | null = null;
  let line2: string | null = null;

  for (let i = 0; i < lines.length - 1; i++) {
    const candidate1 = lines[i];
    const candidate2 = lines[i + 1];
    if (
      candidate1.startsWith('1 ') &&
      candidate2.startsWith('2 ') &&
      candidate1.length >= 68 &&
      candidate2.length >= 68
    ) {
      line1 = candidate1;
      line2 = candidate2;
      break;
    }
  }

  if (!line1 || !line2) return null;

  const parsedEpoch = parseTleEpoch(line1);
  if (!parsedEpoch) return null;

  const satrec = twoline2satrec(line1, line2);
  if (satrec.error !== 0) return null;

  return {
    line1,
    line2,
    epoch: parsedEpoch.epoch,
    epochMs: parsedEpoch.epochMs,
  };
}

/** Build a satellite.js SGP4 `SatRec` from validated TLE lines. */
export function createSatrec(line1: string, line2: string): SatRec {
  return twoline2satrec(line1, line2);
}

/** Convert WGS84 geodetic coordinates (deg, deg, km) to ECEF (km). */
export function geodeticToEcef(point: GeodeticPoint): EcefKm {
  const ecf = geodeticToEcf({
    latitude: degreesToRadians(point.lat),
    longitude: degreesToRadians(point.lon),
    height: point.altKm,
  });
  return { x: ecf.x, y: ecf.y, z: ecf.z };
}

/**
 * Convert ECEF coordinates (km) to WGS84 geodetic `{ lat, lon, altKm }` (deg, deg, km).
 * Uses the exact same WGS84 ellipsoid constants as satellite.js for sub-metre round-trip accuracy.
 */
export function ecefToGeodetic(ecef: EcefKm): GeodeticPoint {
  const { x, y, z } = ecef;
  const r = Math.hypot(x, y);

  if (r < 1e-10) {
    return {
      lat: z >= 0 ? 90 : -90,
      lon: 0,
      altKm: Math.abs(z) - WGS84_B_KM,
    };
  }

  const lonRad = Math.atan2(y, x);
  let latRad = Math.atan2(z, r);
  let c = 1;

  for (let i = 0; i < 20; i++) {
    const sinLat = Math.sin(latRad);
    c = 1 / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
    const nextLat = Math.atan2(z + WGS84_A_KM * c * WGS84_E2 * sinLat, r);
    if (Math.abs(nextLat - latRad) < 1e-13) {
      latRad = nextLat;
      break;
    }
    latRad = nextLat;
  }

  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  c = 1 / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);

  const altKm =
    Math.abs(cosLat) > 1e-10
      ? r / cosLat - WGS84_A_KM * c
      : Math.abs(z) / Math.abs(sinLat) - WGS84_A_KM * c * (1 - WGS84_E2);

  return {
    lat: degreesLat(latRad),
    lon: degreesLong(lonRad),
    altKm,
  };
}

/** Propagate `satrec` at `date` into ECI, ECEF, and WGS84 geodetic coordinates. */
export function propagateEcef(satrec: SatRec, date: Date): PropagatedState | null {
  const pv = propagate(satrec, date);
  if (!pv || !pv.position) return null;

  const { x, y, z } = pv.position;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return null;
  }

  const eci: EciKm = { x, y, z };
  const gmst = gstime(date);
  const ecf = eciToEcf(eci, gmst);
  const gd = eciToGeodetic(eci, gmst);

  return {
    ecef: { x: ecf.x, y: ecf.y, z: ecf.z },
    geodetic: {
      lat: degreesLat(gd.latitude),
      lon: degreesLong(gd.longitude),
      altKm: gd.height,
    },
    eci,
  };
}

/**
 * Populate a 601-sample ECEF ring buffer spanning `[centerSec - 300, centerSec + 300]` at 1 Hz.
 */
export function buildRingBuffer(satrec: SatRec, centerSec: number): RingBuffer {
  const startSec = Math.floor(centerSec) - RING_BUFFER_HALF_SPAN_SEC;
  const count = RING_BUFFER_SAMPLE_COUNT;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  const zs = new Float64Array(count);
  const valid = new Uint8Array(count);

  for (let i = 0; i < count; i++) {
    const sampleSec = startSec + i * RING_BUFFER_STEP_SEC;
    const state = propagateEcef(satrec, new Date(sampleSec * 1000));
    if (state) {
      xs[i] = state.ecef.x;
      ys[i] = state.ecef.y;
      zs[i] = state.ecef.z;
      valid[i] = 1;
    }
  }

  return {
    satrec,
    startSec,
    stepSec: RING_BUFFER_STEP_SEC,
    count,
    xs,
    ys,
    zs,
    valid,
  };
}

/** Return true when `timeSec` is within `marginSec` of either edge of the ring buffer window. */
export function isNearRingBufferEdge(
  buffer: RingBuffer,
  timeSec: number,
  marginSec = 60,
): boolean {
  const endSec = buffer.startSec + (buffer.count - 1) * buffer.stepSec;
  return timeSec < buffer.startSec + marginSec || timeSec > endSec - marginSec;
}

function interpolateBufferEcef(buffer: RingBuffer, timeSec: number): EcefKm | null {
  const offset = (timeSec - buffer.startSec) / buffer.stepSec;
  const maxIndex = buffer.count - 1;

  if (offset >= 0 && offset <= maxIndex) {
    const i0 = Math.floor(offset);
    const i1 = Math.min(i0 + 1, maxIndex);
    if (buffer.valid[i0] === 1 && buffer.valid[i1] === 1) {
      const frac = offset - i0;
      const x = buffer.xs[i0] + (buffer.xs[i1] - buffer.xs[i0]) * frac;
      const y = buffer.ys[i0] + (buffer.ys[i1] - buffer.ys[i0]) * frac;
      const z = buffer.zs[i0] + (buffer.zs[i1] - buffer.zs[i0]) * frac;
      return { x, y, z };
    }
  }

  // Fallback to direct SGP4 propagation if timeSec drifted outside the ring buffer window.
  const direct = propagateEcef(buffer.satrec, new Date(timeSec * 1000));
  return direct ? direct.ecef : null;
}

function applyCorrection(base: EcefKm, correctionEcef?: EcefKm | null): EcefKm {
  if (!correctionEcef) return base;
  return {
    x: base.x + correctionEcef.x,
    y: base.y + correctionEcef.y,
    z: base.z + correctionEcef.z,
  };
}

/**
 * Sample display position at `timeSec` (Unix seconds) via linear ECEF interpolation
 * over the ring buffer, applying an optional additive ECEF correction.
 * Also computes `forwardEcef` at `timeSec + 1 s` for smooth tangent orientation.
 */
export function sampleRingBuffer(
  buffer: RingBuffer,
  timeSec: number,
  correctionEcef?: EcefKm | null,
): RingBufferSample | null {
  const baseEcef = interpolateBufferEcef(buffer, timeSec);
  if (!baseEcef) return null;

  const ecef = applyCorrection(baseEcef, correctionEcef);
  const geodetic = ecefToGeodetic(ecef);

  const aheadBase = interpolateBufferEcef(buffer, timeSec + 1);
  const forwardEcef = aheadBase ? applyCorrection(aheadBase, correctionEcef) : null;

  return {
    lat: geodetic.lat,
    lon: geodetic.lon,
    altKm: geodetic.altKm,
    ecef,
    forwardEcef,
  };
}

/**
 * Build the ±45 minute ground track sampled every 2 minutes (46 points).
 * Applies an optional additive ECEF correction so the track aligns with the corrected station.
 */
export function buildGroundTrack(
  satrec: SatRec,
  centerSec: number,
  correctionEcef?: EcefKm | null,
): GroundTrackSample[] {
  const points: GroundTrackSample[] = [];

  for (
    let offsetMin = -GROUND_TRACK_HALF_SPAN_MIN;
    offsetMin <= GROUND_TRACK_HALF_SPAN_MIN;
    offsetMin += GROUND_TRACK_STEP_MIN
  ) {
    const state = propagateEcef(satrec, new Date((centerSec + offsetMin * 60) * 1000));
    if (!state) continue;

    const gd = correctionEcef
      ? ecefToGeodetic(applyCorrection(state.ecef, correctionEcef))
      : state.geodetic;

    points.push({ lat: gd.lat, lng: gd.lon });
  }

  return points;
}
