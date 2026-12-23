import { describe, expect, it, vi } from 'vitest';
import {
  FIX_STORAGE_KEY,
  LiveFixFetchError,
  WHERETHEISS_URL,
  fetchLiveFix,
  loadStoredFix,
  parseRateLimitRemaining,
  parseRetryAfterMs,
  parseWhereTheIssPayload,
  saveStoredFix,
  validateStoredFix,
  wrapLongitude,
} from './fix';
import type { LiveFix } from './types';

const VERIFIED_API_PAYLOAD = {
  name: 'iss',
  id: 25544,
  latitude: -27.519964505128,
  longitude: -73.477154432258,
  altitude: 422.25005440146,
  velocity: 27573.796403999,
  visibility: 'daylight',
  footprint: 4518.89305828,
  timestamp: 1798048152,
  daynum: 2461398.2425,
  solar_lat: -23.424112749049,
  solar_lon: 272.49204129867,
  units: 'kilometers',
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

describe('wrapLongitude', () => {
  it('wraps [0, 360) and out-of-range longitudes into [-180, 180]', () => {
    expect(wrapLongitude(272.49204129867)).toBeCloseTo(-87.50795870133, 8);
    expect(wrapLongitude(0)).toBe(0);
    expect(wrapLongitude(180)).toBe(180);
    expect(wrapLongitude(-180)).toBe(-180);
    expect(wrapLongitude(181)).toBe(-179);
    expect(wrapLongitude(359)).toBe(-1);
    expect(wrapLongitude(360)).toBe(0);
  });
});

describe('parseWhereTheIssPayload', () => {
  it('parses a verified wheretheiss.at response and wraps solar_lon > 180', () => {
    const receivedAt = 1_798_048_152_400;
    const parsed = parseWhereTheIssPayload(VERIFIED_API_PAYLOAD, receivedAt);
    expect(parsed).not.toBeNull();
    expect(parsed?.lat).toBeCloseTo(-27.5199645, 6);
    expect(parsed?.lon).toBeCloseTo(-73.4771544, 6);
    expect(parsed?.altKm).toBeCloseTo(422.2500544, 6);
    expect(parsed?.velocityKmh).toBeCloseTo(27573.7964, 4);
    expect(parsed?.visibility).toBe('daylight');
    expect(parsed?.timestamp).toBe(1798048152);
    expect(parsed?.receivedAt).toBe(receivedAt);
    expect(parsed?.solarLat).toBeCloseTo(-23.4241127, 6);
    expect(parsed?.solarLon).toBeCloseTo(-87.5079587, 6);
  });

  it('rejects malformed or out-of-range payloads', () => {
    expect(parseWhereTheIssPayload(null, 1_000)).toBeNull();
    expect(parseWhereTheIssPayload({ ...VERIFIED_API_PAYLOAD, latitude: 95 }, 1_000)).toBeNull();
    expect(parseWhereTheIssPayload({ ...VERIFIED_API_PAYLOAD, longitude: -181 }, 1_000)).toBeNull();
    expect(parseWhereTheIssPayload({ ...VERIFIED_API_PAYLOAD, velocity: 0 }, 1_000)).toBeNull();
    expect(
      parseWhereTheIssPayload({ ...VERIFIED_API_PAYLOAD, visibility: 'twilight' }, 1_000),
    ).toBeNull();
  });
});

describe('iss.fix.v1 localStorage persistence & validation', () => {
  const sampleFix: LiveFix = {
    lat: 51.5,
    lon: -0.12,
    altKm: 420.5,
    velocityKmh: 27_580,
    visibility: 'eclipsed',
    timestamp: 1_798_048_152,
    receivedAt: 1_798_048_152_200,
    solarLat: -23.4,
    solarLon: -87.5,
  };

  it('persists and loads a valid LiveFix under iss.fix.v1', () => {
    const storage = createMemoryStorage();
    saveStoredFix(sampleFix, storage);
    expect(storage.getItem(FIX_STORAGE_KEY)).toBeTruthy();
    expect(loadStoredFix(storage)).toEqual(sampleFix);
  });

  it('rejects corrupt JSON and invalid stored shapes cleanly', () => {
    const storage = createMemoryStorage();
    storage.setItem(FIX_STORAGE_KEY, '{broken');
    expect(loadStoredFix(storage)).toBeNull();

    expect(validateStoredFix({ ...sampleFix, lat: Number.NaN })).toBeNull();
    expect(validateStoredFix({ ...sampleFix, altKm: -5 })).toBeNull();
    expect(validateStoredFix({ ...sampleFix, visibility: 'unknown' })).toBeNull();
    expect(validateStoredFix({ ...sampleFix, solarLat: 'bad' })).toBeNull();
    expect(validateStoredFix({ ...sampleFix, solarLon: 270 })?.solarLon).toBe(-90);
  });
});

describe('header parsing & fetchLiveFix', () => {
  it('parses X-Rate-Limit-Remaining and Retry-After (seconds & HTTP-date)', () => {
    const h1 = new Headers({
      'X-Rate-Limit-Remaining': '42',
      'Retry-After': '75',
    });
    expect(parseRateLimitRemaining(h1)).toBe(42);
    expect(parseRetryAfterMs(h1, 1_000)).toBe(75_000);

    const nowMs = Date.parse('2026-12-23T18:00:00Z');
    const h2 = new Headers({
      'X-Rate-Limit-Remaining': 'not-a-number',
      'Retry-After': 'Wed, 23 Dec 2026 18:01:30 GMT',
    });
    expect(parseRateLimitRemaining(h2)).toBeNull();
    expect(parseRetryAfterMs(h2, nowMs)).toBe(90_000);
  });

  it('uses a simple GET with ZERO custom headers and returns fix + rateRemaining', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(input).toBe(WHERETHEISS_URL);
      expect(init?.headers).toBeUndefined();
      return new Response(JSON.stringify(VERIFIED_API_PAYLOAD), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-Rate-Limit-Remaining': '312',
        },
      });
    });

    const times = [1_798_048_152_000, 1_798_048_152_300];
    const nowFn = () => times.shift() ?? 1_798_048_152_300;

    const result = await fetchLiveFix(
      undefined,
      mockFetch as unknown as typeof fetch,
      nowFn,
    );

    expect(result.requestStartMs).toBe(1_798_048_152_000);
    expect(result.responseEndMs).toBe(1_798_048_152_300);
    expect(result.rateRemaining).toBe(312);
    expect(result.fix.solarLon).toBeCloseTo(-87.5079587, 6);
  });

  it('throws LiveFixFetchError with status, Retry-After, and rateRemaining on HTTP 429', async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(JSON.stringify({ error: 'rate limit', status: 429 }), {
        status: 429,
        headers: {
          'X-Rate-Limit-Remaining': '0',
          'Retry-After': '90',
        },
      });
    });

    await expect(
      fetchLiveFix(undefined, mockFetch as unknown as typeof fetch),
    ).rejects.toMatchObject({
      name: 'LiveFixFetchError',
      httpStatus: 429,
      retryAfterMs: 90_000,
      rateRemaining: 0,
    } satisfies Partial<LiveFixFetchError>);
  });
});
