import { describe, expect, it, vi } from 'vitest';
import {
  CELESTRAK_TLE_URL,
  TLE_REFRESH_MS,
  TLE_STORAGE_KEY,
  fetchCelesTrakTle,
  getMsUntilTleRefresh,
  isTleRefreshDue,
  loadStoredTle,
  saveStoredTle,
} from './tle';
import type { StoredTle } from './types';

const LINE1 = '1 25544U 98067A   26357.51045748  .00004187  00000+0  81399-4 0  9990';
const LINE2 = '2 25544  51.6328  83.0428 0006747 159.0065 201.1202 15.49964450601105';
const SAMPLE_TLE: StoredTle = {
  line1: LINE1,
  line2: LINE2,
  epoch: '2026-12-23T12:15:03.526Z',
  fetchedAt: 1_798_040_000_000,
};

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe('TLE storage & refresh policy', () => {
  it('saves and loads a valid StoredTle under iss.tle.v1', () => {
    const storage = createMemoryStorage();
    saveStoredTle(SAMPLE_TLE, storage);
    expect(storage.getItem(TLE_STORAGE_KEY)).toBeTruthy();
    expect(loadStoredTle(storage)).toEqual(SAMPLE_TLE);
  });

  it('rejects malformed JSON or invalid TLE payloads safely', () => {
    const storage = createMemoryStorage();
    storage.setItem(TLE_STORAGE_KEY, '{not json');
    expect(loadStoredTle(storage)).toBeNull();

    storage.setItem(
      TLE_STORAGE_KEY,
      JSON.stringify({ line1: 'bad', line2: 'bad', epoch: '2026-12-23T00:00:00Z', fetchedAt: 100 }),
    );
    expect(loadStoredTle(storage)).toBeNull();

    storage.setItem(
      TLE_STORAGE_KEY,
      JSON.stringify({ line1: LINE1, line2: LINE2, epoch: 'not-a-date', fetchedAt: 100 }),
    );
    expect(loadStoredTle(storage)).toBeNull();
  });

  it('enforces the 2-hour refresh cadence', () => {
    const base = SAMPLE_TLE.fetchedAt;
    expect(isTleRefreshDue(null, base)).toBe(true);
    expect(isTleRefreshDue(SAMPLE_TLE, base + TLE_REFRESH_MS - 1)).toBe(false);
    expect(isTleRefreshDue(SAMPLE_TLE, base + TLE_REFRESH_MS)).toBe(true);
    expect(getMsUntilTleRefresh(SAMPLE_TLE, base + 60_000)).toBe(TLE_REFRESH_MS - 60_000);
  });
});

describe('fetchCelesTrakTle', () => {
  it('fetches via simple GET without custom headers and parses 3-line TLE text', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(input).toBe(CELESTRAK_TLE_URL);
      expect(init?.headers).toBeUndefined();
      return new Response(`ISS (ZARYA)\n${LINE1}\n${LINE2}\n`, { status: 200 });
    });

    const result = await fetchCelesTrakTle(undefined, mockFetch as unknown as typeof fetch);
    expect(result.line1).toBe(LINE1);
    expect(result.line2).toBe(LINE2);
    expect(result.epoch).toBe('2026-12-23T12:15:03.526Z');
    expect(result.fetchedAt).toBeGreaterThan(0);
  });

  it('throws on any non-200 HTTP response', async () => {
    const mockFetch = vi.fn(async () => new Response('Rate limited', { status: 403 }));
    await expect(
      fetchCelesTrakTle(undefined, mockFetch as unknown as typeof fetch),
    ).rejects.toThrow(/HTTP 403/);
  });
});
