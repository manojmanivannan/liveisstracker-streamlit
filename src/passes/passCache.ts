import { findPasses } from './findPasses';
import type { FindPassesOptions, Pass, PassObserver } from './types';

export const DEFAULT_PASS_CACHE_MAX_ENTRIES = 32;

/**
 * Memoisation key per SPEC.md §6:
 * `${lat.toFixed(3)},${lon.toFixed(3)}@${tle.epoch}`
 */
export function makePassCacheKey(observer: PassObserver, tleEpoch: string): string {
  return `${observer.lat.toFixed(3)},${observer.lon.toFixed(3)}@${tleEpoch}`;
}

export interface PassCache {
  readonly size: () => number;
  readonly has: (key: string) => boolean;
  readonly get: (key: string) => readonly Pass[] | undefined;
  readonly set: (key: string, passes: readonly Pass[]) => void;
  readonly delete: (key: string) => boolean;
  readonly clear: () => void;
  readonly getOrCompute: (
    options: FindPassesOptions,
    compute?: (options: FindPassesOptions) => Pass[],
  ) => readonly Pass[];
}

/**
 * Create a bounded in-memory LRU cache for pass prediction results,
 * keyed by `${lat.toFixed(3)},${lon.toFixed(3)}@${tle.epoch}`.
 */
export function createPassCache(maxEntries = DEFAULT_PASS_CACHE_MAX_ENTRIES): PassCache {
  const limit = Math.max(1, Math.floor(maxEntries));
  const store = new Map<string, readonly Pass[]>();

  const get = (key: string): readonly Pass[] | undefined => {
    const existing = store.get(key);
    if (existing === undefined) return undefined;
    // Refresh recency for LRU eviction.
    store.delete(key);
    store.set(key, existing);
    return existing;
  };

  const set = (key: string, passes: readonly Pass[]): void => {
    if (store.has(key)) {
      store.delete(key);
    } else if (store.size >= limit) {
      const oldestKey = store.keys().next().value;
      if (oldestKey !== undefined) {
        store.delete(oldestKey);
      }
    }
    store.set(key, passes);
  };

  const getOrCompute = (
    options: FindPassesOptions,
    compute: (opts: FindPassesOptions) => Pass[] = findPasses,
  ): readonly Pass[] => {
    const key = makePassCacheKey(options.observer, options.tle.epoch);
    const cached = get(key);
    if (cached !== undefined) {
      return cached;
    }
    const computed = compute(options);
    set(key, computed);
    return computed;
  };

  return {
    size: () => store.size,
    has: (key: string) => store.has(key),
    get,
    set,
    delete: (key: string) => store.delete(key),
    clear: () => store.clear(),
    getOrCompute,
  };
}

/** Default shared in-memory pass cache used by `PassPanel`. */
export const defaultPassCache = createPassCache();

/** Convenience helper that memoises `findPasses` through `defaultPassCache`. */
export function findPassesCached(options: FindPassesOptions): readonly Pass[] {
  return defaultPassCache.getOrCompute(options, findPasses);
}
