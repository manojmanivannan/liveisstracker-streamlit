import type { LiveFix } from './types';

export const FIX_STORAGE_KEY = 'iss.fix.v1';
export const WHERETHEISS_URL = 'https://api.wheretheiss.at/v1/satellites/25544';
export const FIX_FETCH_TIMEOUT_MS = 10_000;

export interface LiveFixFetchResult {
  readonly fix: LiveFix;
  readonly requestStartMs: number;
  readonly responseEndMs: number;
  readonly rateRemaining: number | null;
}

export class LiveFixFetchError extends Error {
  readonly httpStatus: number | undefined;
  readonly retryAfterMs: number | null;
  readonly rateRemaining: number | null;

  constructor(
    message: string,
    options?: {
      httpStatus?: number;
      retryAfterMs?: number | null;
      rateRemaining?: number | null;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'LiveFixFetchError';
    this.httpStatus = options?.httpStatus;
    this.retryAfterMs = options?.retryAfterMs ?? null;
    this.rateRemaining = options?.rateRemaining ?? null;
  }
}

function getDefaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function isFiniteInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Wrap any longitude angle in degrees (including `[0, 360)` from `wheretheiss.at` `solar_lon`)
 * into the standard `[-180, 180]` range.
 */
export function wrapLongitude(lon: number): number {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lon > 0 ? 180 : wrapped;
}

/** Parse `X-Rate-Limit-Remaining` header into a non-negative integer, or `null` if absent/invalid. */
export function parseRateLimitRemaining(headers: Pick<Headers, 'get'>): number | null {
  const raw = headers.get('X-Rate-Limit-Remaining');
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * Parse HTTP `Retry-After` header (delta seconds or HTTP-date) into milliseconds,
 * or `null` if absent/invalid.
 */
export function parseRetryAfterMs(
  headers: Pick<Headers, 'get'>,
  nowMs = Date.now(),
): number | null {
  const raw = headers.get('Retry-After');
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number.parseFloat(trimmed);
    return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : null;
  }

  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    return Math.max(0, parsedDateMs - nowMs);
  }

  return null;
}

/**
 * Parse and validate a `wheretheiss.at` `/v1/satellites/25544` JSON payload into a `LiveFix`.
 * Wraps `solar_lon` from `[0, 360)` into `[-180, 180]`.
 */
export function parseWhereTheIssPayload(
  raw: unknown,
  receivedAtMs = Date.now(),
): LiveFix | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;

  if (
    !isFiniteInRange(data.latitude, -90, 90) ||
    !isFiniteInRange(data.longitude, -180, 180) ||
    !isPositiveFinite(data.altitude) ||
    !isPositiveFinite(data.velocity) ||
    !isPositiveFinite(data.timestamp) ||
    !isPositiveFinite(receivedAtMs)
  ) {
    return null;
  }

  const visibility = data.visibility;
  if (visibility !== 'daylight' && visibility !== 'eclipsed') {
    return null;
  }

  const hasSolarLat = data.solar_lat !== undefined;
  const hasSolarLon = data.solar_lon !== undefined;
  let solarLat: number | undefined;
  let solarLon: number | undefined;

  if (
    hasSolarLat &&
    hasSolarLon &&
    isFiniteInRange(data.solar_lat, -90, 90) &&
    typeof data.solar_lon === 'number' &&
    Number.isFinite(data.solar_lon)
  ) {
    solarLat = data.solar_lat;
    solarLon = wrapLongitude(data.solar_lon);
  }

  return {
    lat: data.latitude,
    lon: data.longitude,
    altKm: data.altitude,
    velocityKmh: data.velocity,
    visibility,
    timestamp: data.timestamp,
    receivedAt: receivedAtMs,
    ...(solarLat !== undefined && solarLon !== undefined ? { solarLat, solarLon } : {}),
  };
}

/** Strictly validate raw parsed JSON against the `iss.fix.v1` localStorage schema. */
export function validateStoredFix(raw: unknown): LiveFix | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;

  if (
    !isFiniteInRange(candidate.lat, -90, 90) ||
    !isFiniteInRange(candidate.lon, -180, 180) ||
    !isPositiveFinite(candidate.altKm) ||
    !isPositiveFinite(candidate.velocityKmh) ||
    !isPositiveFinite(candidate.timestamp) ||
    !isPositiveFinite(candidate.receivedAt)
  ) {
    return null;
  }

  const visibility = candidate.visibility;
  if (visibility !== 'daylight' && visibility !== 'eclipsed') {
    return null;
  }

  let solarLat: number | undefined;
  let solarLon: number | undefined;

  if (candidate.solarLat !== undefined || candidate.solarLon !== undefined) {
    if (
      !isFiniteInRange(candidate.solarLat, -90, 90) ||
      typeof candidate.solarLon !== 'number' ||
      !Number.isFinite(candidate.solarLon)
    ) {
      return null;
    }
    solarLat = candidate.solarLat;
    solarLon = wrapLongitude(candidate.solarLon);
  }

  return {
    lat: candidate.lat,
    lon: candidate.lon,
    altKm: candidate.altKm,
    velocityKmh: candidate.velocityKmh,
    visibility,
    timestamp: candidate.timestamp,
    receivedAt: candidate.receivedAt,
    ...(solarLat !== undefined && solarLon !== undefined ? { solarLat, solarLon } : {}),
  };
}

/** Load and validate the last persisted live fix from `localStorage` (`iss.fix.v1`). */
export function loadStoredFix(storage?: Pick<Storage, 'getItem'> | null): LiveFix | null {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return null;

  try {
    const raw = store.getItem(FIX_STORAGE_KEY);
    if (!raw) return null;
    return validateStoredFix(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Persist a live fix into `localStorage` under `iss.fix.v1`, ignoring storage errors. */
export function saveStoredFix(
  fix: LiveFix,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return;

  try {
    const payload: Record<string, unknown> = {
      lat: fix.lat,
      lon: fix.lon,
      altKm: fix.altKm,
      velocityKmh: fix.velocityKmh,
      visibility: fix.visibility,
      timestamp: fix.timestamp,
      receivedAt: fix.receivedAt,
    };
    if (fix.solarLat !== undefined && fix.solarLon !== undefined) {
      payload.solarLat = fix.solarLat;
      payload.solarLon = fix.solarLon;
    }
    store.setItem(FIX_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage errors (private browsing, quota exceeded).
  }
}

/**
 * Fetch a live ISS fix from `wheretheiss.at`.
 * CRITICAL: Uses a simple GET with ZERO custom headers to avoid a CORS `OPTIONS` preflight
 * (which `wheretheiss.at` rejects with HTTP 401).
 */
export async function fetchLiveFix(
  externalSignal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
  nowFn: () => number = Date.now,
): Promise<LiveFixFetchResult> {
  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(() => {
    controller.abort(new Error('Live fix request timed out'));
  }, FIX_FETCH_TIMEOUT_MS);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      globalThis.clearTimeout(timeoutId);
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const requestStartMs = nowFn();

  try {
    // Simple GET with NO custom headers to avoid CORS preflight.
    const response = await fetchFn(WHERETHEISS_URL, {
      signal: controller.signal,
    });
    const responseEndMs = nowFn();

    const rateRemaining = parseRateLimitRemaining(response.headers);
    const retryAfterMs = parseRetryAfterMs(response.headers, responseEndMs);

    if (!response.ok) {
      throw new LiveFixFetchError(`wheretheiss.at request failed with HTTP ${response.status}`, {
        httpStatus: response.status,
        retryAfterMs,
        rateRemaining,
      });
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch (err) {
      throw new LiveFixFetchError('wheretheiss.at returned invalid JSON', {
        httpStatus: response.status,
        rateRemaining,
        cause: err,
      });
    }

    const fix = parseWhereTheIssPayload(json, responseEndMs);
    if (!fix) {
      throw new LiveFixFetchError('wheretheiss.at returned an invalid live fix payload', {
        httpStatus: response.status,
        rateRemaining,
      });
    }

    return {
      fix,
      requestStartMs,
      responseEndMs,
      rateRemaining,
    };
  } finally {
    globalThis.clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}
