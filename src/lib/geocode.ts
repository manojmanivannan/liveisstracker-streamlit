import type { HomeCity } from '../live/types';

export const NOMINATIM_SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
export const HOME_STORAGE_KEY = 'iss.home.v1';
export const RECENT_STORAGE_KEY = 'iss.recent';
export const GEOCODE_CACHE_STORAGE_KEY = 'iss.geocode.v1';

export const DEFAULT_HOME_CITY: HomeCity = {
  name: 'London',
  lat: 51.5074,
  lon: -0.1278,
};

export const GEOCODE_MAX_RESULTS = 5;
export const GEOCODE_MIN_SPACING_MS = 1_000;
export const GEOCODE_FETCH_TIMEOUT_MS = 10_000;
export const GEOCODE_CACHE_MAX_ENTRIES = 30;
export const GEOCODE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const RECENT_MAX_PICKS = 3;

export type GeocodeStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface GeocodeCacheEntry {
  readonly query: string;
  readonly results: readonly HomeCity[];
  readonly cachedAt: number;
}

export interface SearchPlacesOptions {
  readonly signal?: AbortSignal;
  readonly fetchFn?: typeof fetch;
  readonly storage?: GeocodeStorage | null;
  readonly nowFn?: () => number;
  readonly sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export class GeocodeParseError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'GeocodeParseError';
  }
}

export class GeocodeFetchError extends Error {
  readonly httpStatus: number | undefined;

  constructor(message: string, options?: { httpStatus?: number; cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'GeocodeFetchError';
    this.httpStatus = options?.httpStatus;
  }
}

// Module-level timestamp enforcing at least 1 s between actual network requests to Nominatim.
let nextAllowedRequestAtMs = 0;

/** Reset module-level Nominatim rate-limit state (primarily for unit tests). */
export function resetGeocodeRateLimit(): void {
  nextAllowedRequestAtMs = 0;
}

function getDefaultStorage(): GeocodeStorage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason;
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal.reason));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      globalThis.clearTimeout(timerId);
      reject(createAbortError(signal?.reason));
    };
    const timerId = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseFiniteCoord(value: unknown, min: number, max: number): number | null {
  let num: number;
  if (typeof value === 'number') {
    num = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    num = Number(trimmed);
  } else {
    return null;
  }
  if (!Number.isFinite(num) || num < min || num > max) {
    return null;
  }
  return num;
}

function validateHomeCity(raw: unknown): HomeCity | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate.name !== 'string') return null;
  const name = candidate.name.trim();
  if (name.length === 0) return null;

  const lat =
    typeof candidate.lat === 'number' &&
    Number.isFinite(candidate.lat) &&
    candidate.lat >= -90 &&
    candidate.lat <= 90
      ? candidate.lat
      : null;
  const lon =
    typeof candidate.lon === 'number' &&
    Number.isFinite(candidate.lon) &&
    candidate.lon >= -180 &&
    candidate.lon <= 180
      ? candidate.lon
      : null;

  if (lat === null || lon === null) return null;
  return { name, lat, lon };
}

function formatConcisePlaceName(item: Record<string, unknown>): string | null {
  const rawName = typeof item.name === 'string' ? item.name.trim() : '';
  const rawDisplay = typeof item.display_name === 'string' ? item.display_name.trim() : '';
  const parts = rawDisplay
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  const primary = rawName.length > 0 ? rawName : (parts[0] ?? '');
  if (primary.length === 0) return null;

  const country = parts.length >= 2 ? parts[parts.length - 1] : '';
  if (country.length > 0 && country.toLowerCase() !== primary.toLowerCase()) {
    return `${primary}, ${country}`;
  }
  return primary;
}

/**
 * Normalize a geocoding search query for consistent cache lookup.
 */
export function normalizeGeocodeQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Build the keyless Nominatim `jsonv2` search URL (`limit=5`).
 */
export function buildNominatimSearchUrl(query: string): string {
  const url = new URL(NOMINATIM_SEARCH_URL);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('limit', String(GEOCODE_MAX_RESULTS));
  url.searchParams.set('q', query.trim());
  return url.toString();
}

/**
 * Pure parser for Nominatim `format=jsonv2` responses.
 * - Accepts a valid array, skips malformed entries, and caps output at 5 places.
 * - Returns `[]` for an empty array.
 * - Throws `GeocodeParseError` on non-array / malformed top-level bodies.
 */
export function parseNominatimResponse(payload: unknown): HomeCity[] {
  if (!Array.isArray(payload)) {
    throw new GeocodeParseError('Nominatim response must be a JSON array');
  }

  const results: HomeCity[] = [];
  for (const rawItem of payload) {
    if (results.length >= GEOCODE_MAX_RESULTS) break;
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;

    const item = rawItem as Record<string, unknown>;
    const lat = parseFiniteCoord(item.lat, -90, 90);
    const lon = parseFiniteCoord(item.lon, -180, 180);
    if (lat === null || lon === null) continue;

    const name = formatConcisePlaceName(item);
    if (!name) continue;

    results.push({ name, lat, lon });
  }

  return results;
}

/**
 * Load persisted home city from `iss.home.v1`.
 * - First visit (key missing) → defaults to London `(51.5074, -0.1278)`.
 * - Explicitly cleared (`null` stored) → returns `null`.
 * - Valid saved city → returns `{ name, lat, lon }`.
 */
export function loadHomeCity(storage?: Pick<Storage, 'getItem'> | null): HomeCity | null {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return DEFAULT_HOME_CITY;

  try {
    const raw = store.getItem(HOME_STORAGE_KEY);
    if (raw === null) return DEFAULT_HOME_CITY;

    const parsed: unknown = JSON.parse(raw);
    if (parsed === null) return null;

    return validateHomeCity(parsed) ?? DEFAULT_HOME_CITY;
  } catch {
    return DEFAULT_HOME_CITY;
  }
}

/**
 * Persist chosen home city under `iss.home.v1`, or `null` when explicitly cleared.
 */
export function saveHomeCity(
  city: HomeCity | null,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return;

  try {
    if (city === null) {
      store.setItem(HOME_STORAGE_KEY, 'null');
      return;
    }
    store.setItem(
      HOME_STORAGE_KEY,
      JSON.stringify({
        name: city.name,
        lat: city.lat,
        lon: city.lon,
      }),
    );
  } catch {
    // Ignore storage errors (private browsing, quota exceeded).
  }
}

/**
 * Load up to 3 recent city picks from `iss.recent`.
 */
export function loadRecentCities(storage?: Pick<Storage, 'getItem'> | null): HomeCity[] {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return [];

  try {
    const raw = store.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const cities: HomeCity[] = [];
    for (const item of parsed) {
      const valid = validateHomeCity(item);
      if (valid) {
        cities.push(valid);
        if (cities.length >= RECENT_MAX_PICKS) break;
      }
    }
    return cities;
  } catch {
    return [];
  }
}

/**
 * Prepend a chosen city into `iss.recent` (deduplicated, capped at 3) and persist.
 */
export function recordRecentCity(
  city: HomeCity,
  storage?: GeocodeStorage | null,
): HomeCity[] {
  const store = storage === undefined ? getDefaultStorage() : storage;
  const existing = loadRecentCities(store);
  const key = city.name.trim().toLowerCase();

  const deduped = existing.filter(
    (entry) =>
      entry.name.trim().toLowerCase() !== key &&
      !(Math.abs(entry.lat - city.lat) < 1e-4 && Math.abs(entry.lon - city.lon) < 1e-4),
  );
  const next = [{ name: city.name.trim(), lat: city.lat, lon: city.lon }, ...deduped].slice(
    0,
    RECENT_MAX_PICKS,
  );

  if (store) {
    try {
      store.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors.
    }
  }

  return next;
}

function loadGeocodeCacheEntries(
  store: Pick<Storage, 'getItem'> | null,
  nowMs: number,
): GeocodeCacheEntry[] {
  if (!store) return [];

  try {
    const raw = store.getItem(GEOCODE_CACHE_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const validEntries: GeocodeCacheEntry[] = [];
    for (const rawEntry of parsed) {
      if (!rawEntry || typeof rawEntry !== 'object') continue;
      const entry = rawEntry as Record<string, unknown>;
      if (typeof entry.query !== 'string') continue;
      const query = normalizeGeocodeQuery(entry.query);
      if (query.length === 0) continue;

      if (
        typeof entry.cachedAt !== 'number' ||
        !Number.isFinite(entry.cachedAt) ||
        entry.cachedAt <= 0
      ) {
        continue;
      }

      if (nowMs - entry.cachedAt > GEOCODE_CACHE_TTL_MS) {
        continue;
      }

      if (!Array.isArray(entry.results)) continue;
      const results: HomeCity[] = [];
      for (const rawCity of entry.results) {
        const valid = validateHomeCity(rawCity);
        if (valid) {
          results.push(valid);
          if (results.length >= GEOCODE_MAX_RESULTS) break;
        }
      }

      validEntries.push({
        query,
        results,
        cachedAt: entry.cachedAt,
      });
    }

    return validEntries.slice(-GEOCODE_CACHE_MAX_ENTRIES);
  } catch {
    return [];
  }
}

function saveGeocodeCacheEntries(
  entries: readonly GeocodeCacheEntry[],
  store: Pick<Storage, 'setItem'> | null,
): void {
  if (!store) return;
  try {
    store.setItem(
      GEOCODE_CACHE_STORAGE_KEY,
      JSON.stringify(entries.slice(-GEOCODE_CACHE_MAX_ENTRIES)),
    );
  } catch {
    // Ignore storage errors.
  }
}

/**
 * Look up a non-expired cached geocoding query in `iss.geocode.v1` (7-day TTL).
 */
export function getCachedGeocode(
  query: string,
  storage?: GeocodeStorage | null,
  nowMs = Date.now(),
): HomeCity[] | null {
  const normalized = normalizeGeocodeQuery(query);
  if (normalized.length === 0) return null;

  const store = storage === undefined ? getDefaultStorage() : storage;
  const entries = loadGeocodeCacheEntries(store, nowMs);
  const index = entries.findIndex((entry) => entry.query === normalized);
  if (index === -1) return null;

  const hit = entries[index];
  // Promote hit to most-recently-used position.
  if (index !== entries.length - 1) {
    const reordered = [...entries.slice(0, index), ...entries.slice(index + 1), hit];
    saveGeocodeCacheEntries(reordered, store);
  }
  return [...hit.results];
}

/**
 * Store a geocoding query result in `iss.geocode.v1` with 7-day TTL and 30-entry LRU cap.
 */
export function setCachedGeocode(
  query: string,
  results: readonly HomeCity[],
  storage?: GeocodeStorage | null,
  nowMs = Date.now(),
): void {
  const normalized = normalizeGeocodeQuery(query);
  if (normalized.length === 0) return;

  const store = storage === undefined ? getDefaultStorage() : storage;
  const existing = loadGeocodeCacheEntries(store, nowMs).filter(
    (entry) => entry.query !== normalized,
  );
  const next: GeocodeCacheEntry[] = [
    ...existing,
    {
      query: normalized,
      results: results.slice(0, GEOCODE_MAX_RESULTS),
      cachedAt: nowMs,
    },
  ].slice(-GEOCODE_CACHE_MAX_ENTRIES);

  saveGeocodeCacheEntries(next, store);
}

/**
 * Search for places via keyless Nominatim (`format=jsonv2&limit=5`).
 * - Checks the 7-day / 30-entry `iss.geocode.v1` cache first.
 * - Enforces a module-level minimum 1 s spacing between actual network requests.
 * - Uses a simple GET with zero custom headers so browser `Referer` satisfies policy.
 */
export async function searchPlaces(
  query: string,
  options: SearchPlacesOptions = {},
): Promise<HomeCity[]> {
  const trimmed = query.trim();
  if (trimmed.length === 0) return [];

  const fetchFn = options.fetchFn ?? fetch;
  const storage = options.storage;
  const nowFn = options.nowFn ?? Date.now;
  const sleepFn = options.sleepFn ?? defaultSleep;
  const externalSignal = options.signal;

  const cached = getCachedGeocode(trimmed, storage, nowFn());
  if (cached !== null) {
    return cached;
  }

  if (externalSignal?.aborted) {
    throw createAbortError(externalSignal.reason);
  }

  // Reserve a network slot spaced at least 1 s after the previous request.
  const now = nowFn();
  const scheduledAtMs = Math.max(now, nextAllowedRequestAtMs);
  nextAllowedRequestAtMs = scheduledAtMs + GEOCODE_MIN_SPACING_MS;
  const waitMs = scheduledAtMs - now;

  if (waitMs > 0) {
    await sleepFn(waitMs, externalSignal);
  }

  if (externalSignal?.aborted) {
    throw createAbortError(externalSignal.reason);
  }

  nextAllowedRequestAtMs = Math.max(nextAllowedRequestAtMs, nowFn() + GEOCODE_MIN_SPACING_MS);

  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(() => {
    controller.abort(new Error('Nominatim search request timed out'));
  }, GEOCODE_FETCH_TIMEOUT_MS);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    // Simple GET with NO custom headers (browser Referer satisfies Nominatim policy).
    const response = await fetchFn(buildNominatimSearchUrl(trimmed), {
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new GeocodeFetchError(`Nominatim request failed with HTTP ${response.status}`, {
        httpStatus: response.status,
      });
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch (err) {
      throw new GeocodeParseError('Nominatim returned invalid JSON', { cause: err });
    }

    const results = parseNominatimResponse(json);
    setCachedGeocode(trimmed, results, storage, nowFn());
    return results;
  } finally {
    globalThis.clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}
