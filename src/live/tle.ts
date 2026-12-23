import { parseTleText } from '../lib/propagate';
import type { StoredTle } from './types';

export const TLE_STORAGE_KEY = 'iss.tle.v1';
export const CELESTRAK_TLE_URL =
  'https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=tle';

export const TLE_REFRESH_MS = 2 * 60 * 60 * 1000; // 2 hours
export const TLE_RETRY_MS = 15 * 60 * 1000; // 15 minutes
export const TLE_FETCH_TIMEOUT_MS = 10_000; // 10 seconds

function getDefaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Validate raw parsed JSON against the `iss.tle.v1` schema and SGP4 parser. */
export function validateStoredTle(raw: unknown): StoredTle | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;

  if (
    typeof candidate.line1 !== 'string' ||
    typeof candidate.line2 !== 'string' ||
    typeof candidate.epoch !== 'string' ||
    typeof candidate.fetchedAt !== 'number' ||
    !Number.isFinite(candidate.fetchedAt) ||
    candidate.fetchedAt <= 0
  ) {
    return null;
  }

  if (Number.isNaN(Date.parse(candidate.epoch))) {
    return null;
  }

  const parsed = parseTleText(`${candidate.line1}\n${candidate.line2}`);
  if (!parsed) return null;

  return {
    line1: parsed.line1,
    line2: parsed.line2,
    epoch: candidate.epoch,
    fetchedAt: candidate.fetchedAt,
  };
}

/** Load and validate the cached TLE from `localStorage` (`iss.tle.v1`). */
export function loadStoredTle(storage?: Pick<Storage, 'getItem'> | null): StoredTle | null {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return null;

  try {
    const raw = store.getItem(TLE_STORAGE_KEY);
    if (!raw) return null;
    return validateStoredTle(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Persist a TLE into `localStorage` under `iss.tle.v1`, ignoring storage quota/privacy errors. */
export function saveStoredTle(
  tle: StoredTle,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return;

  try {
    store.setItem(
      TLE_STORAGE_KEY,
      JSON.stringify({
        line1: tle.line1,
        line2: tle.line2,
        epoch: tle.epoch,
        fetchedAt: tle.fetchedAt,
      }),
    );
  } catch {
    // Ignore storage errors (private browsing, quota exceeded).
  }
}

/** Return true if no TLE is cached or the cached TLE is at least 2 hours old. */
export function isTleRefreshDue(tle: StoredTle | null, nowMs = Date.now()): boolean {
  if (!tle) return true;
  return nowMs - tle.fetchedAt >= TLE_REFRESH_MS;
}

/** Milliseconds remaining until the next scheduled 2-hour CelesTrak TLE refresh. */
export function getMsUntilTleRefresh(tle: StoredTle | null, nowMs = Date.now()): number {
  if (!tle) return 0;
  return Math.max(0, TLE_REFRESH_MS - (nowMs - tle.fetchedAt));
}

/**
 * Fetch the ISS TLE from CelesTrak using a simple GET (no custom headers) and 10 s timeout.
 * Throws on any non-200 HTTP response, network error, timeout, or invalid TLE payload.
 */
export async function fetchCelesTrakTle(
  externalSignal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<StoredTle> {
  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(() => {
    controller.abort(new Error('TLE request timed out'));
  }, TLE_FETCH_TIMEOUT_MS);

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

  try {
    // Simple GET without custom headers to avoid CORS preflight.
    const response = await fetchFn(CELESTRAK_TLE_URL, {
      signal: controller.signal,
    });

    if (response.status !== 200) {
      throw new Error(`CelesTrak TLE request failed with HTTP ${response.status}`);
    }

    const text = await response.text();
    const parsed = parseTleText(text);
    if (!parsed) {
      throw new Error('CelesTrak returned an invalid TLE payload');
    }

    return {
      line1: parsed.line1,
      line2: parsed.line2,
      epoch: parsed.epoch,
      fetchedAt: Date.now(),
    };
  } finally {
    globalThis.clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}
