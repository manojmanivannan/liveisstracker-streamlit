import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_HOME_CITY,
  GEOCODE_CACHE_MAX_ENTRIES,
  GEOCODE_CACHE_STORAGE_KEY,
  GEOCODE_CACHE_TTL_MS,
  GEOCODE_MIN_SPACING_MS,
  HOME_STORAGE_KEY,
  RECENT_STORAGE_KEY,
  GeocodeFetchError,
  GeocodeParseError,
  buildNominatimSearchUrl,
  getCachedGeocode,
  loadHomeCity,
  loadRecentCities,
  parseNominatimResponse,
  recordRecentCity,
  resetGeocodeRateLimit,
  saveHomeCity,
  searchPlaces,
  setCachedGeocode,
  type GeocodeStorage,
} from './geocode';

function createMemoryStorage(): GeocodeStorage & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe('parseNominatimResponse', () => {
  it('parses valid jsonv2 hits into concise HomeCity items and caps at 5', () => {
    const payload = [
      {
        place_id: 1,
        lat: '51.5074456',
        lon: '-0.1277653',
        name: 'London',
        display_name: 'London, Greater London, England, United Kingdom',
      },
      {
        place_id: 2,
        lat: '42.9832406',
        lon: '-81.243372',
        name: 'London',
        display_name: 'London, Southwestern Ontario, Ontario, Canada',
      },
      {
        place_id: 3,
        lat: 1.2899175,
        lon: 103.8519072,
        name: 'Singapore',
        display_name: 'Singapore',
      },
      {
        place_id: 4,
        lat: '48.8588897',
        lon: '2.320041',
        display_name: 'Paris, Île-de-France, France',
      },
      {
        place_id: 5,
        lat: '35.6768601',
        lon: '139.7638947',
        name: 'Tokyo',
        display_name: 'Tokyo, Japan',
      },
      {
        place_id: 6,
        lat: '40.7127281',
        lon: '-74.0060152',
        name: 'New York',
        display_name: 'City of New York, New York, United States',
      },
    ];

    const parsed = parseNominatimResponse(payload);
    expect(parsed).toHaveLength(5);
    expect(parsed[0]).toEqual({
      name: 'London, United Kingdom',
      lat: 51.5074456,
      lon: -0.1277653,
    });
    expect(parsed[1]).toEqual({
      name: 'London, Canada',
      lat: 42.9832406,
      lon: -81.243372,
    });
    expect(parsed[2]).toEqual({
      name: 'Singapore',
      lat: 1.2899175,
      lon: 103.8519072,
    });
    expect(parsed[3]).toEqual({
      name: 'Paris, France',
      lat: 48.8588897,
      lon: 2.320041,
    });
    expect(parsed[4]).toEqual({
      name: 'Tokyo, Japan',
      lat: 35.6768601,
      lon: 139.7638947,
    });
  });

  it('returns an empty array for [] and skips malformed entries inside an array', () => {
    expect(parseNominatimResponse([])).toEqual([]);

    const mixed = [
      null,
      'not-an-object',
      { name: 'Bad Lat', lat: 'not-a-number', lon: '10' },
      { name: 'Out of Range', lat: '95', lon: '10' },
      { lat: '10', lon: '20' }, // missing both name and display_name
      {
        name: 'Berlin',
        display_name: 'Berlin, Germany',
        lat: '52.5170365',
        lon: '13.3888599',
      },
    ];
    expect(parseNominatimResponse(mixed)).toEqual([
      { name: 'Berlin, Germany', lat: 52.5170365, lon: 13.3888599 },
    ]);
  });

  it('throws GeocodeParseError on non-array / malformed top-level bodies', () => {
    expect(() => parseNominatimResponse(null)).toThrow(GeocodeParseError);
    expect(() => parseNominatimResponse(undefined)).toThrow(GeocodeParseError);
    expect(() => parseNominatimResponse({ error: 'Unable to geocode' })).toThrow(GeocodeParseError);
    expect(() => parseNominatimResponse('<html>error</html>')).toThrow(GeocodeParseError);
    expect(() => parseNominatimResponse(42)).toThrow(GeocodeParseError);
  });
});

describe('home city & recent picks persistence', () => {
  it('defaults to London on first visit, restores saved city, and preserves cleared state', () => {
    const storage = createMemoryStorage();

    // First visit (no key set): defaults to London
    expect(loadHomeCity(storage)).toEqual(DEFAULT_HOME_CITY);
    expect(loadHomeCity(storage)).toEqual({ name: 'London', lat: 51.5074, lon: -0.1278 });

    // Persisted city survives reload
    const tokyo = { name: 'Tokyo, Japan', lat: 35.6762, lon: 139.6503 };
    saveHomeCity(tokyo, storage);
    expect(storage.map.get(HOME_STORAGE_KEY)).toBe(JSON.stringify(tokyo));
    expect(loadHomeCity(storage)).toEqual(tokyo);

    // Explicitly cleared state (`null`) survives reload without reverting to London
    saveHomeCity(null, storage);
    expect(storage.map.get(HOME_STORAGE_KEY)).toBe('null');
    expect(loadHomeCity(storage)).toBeNull();

    // Corrupted JSON falls back safely to London
    storage.map.set(HOME_STORAGE_KEY, '{not-json');
    expect(loadHomeCity(storage)).toEqual(DEFAULT_HOME_CITY);

    // Invalid shape falls back safely to London
    storage.map.set(HOME_STORAGE_KEY, JSON.stringify({ name: 'Bad', lat: 999, lon: 0 }));
    expect(loadHomeCity(storage)).toEqual(DEFAULT_HOME_CITY);
  });

  it('persists up to 3 deduplicated recent picks under iss.recent', () => {
    const storage = createMemoryStorage();
    const a = { name: 'Paris, France', lat: 48.8566, lon: 2.3522 };
    const b = { name: 'Tokyo, Japan', lat: 35.6762, lon: 139.6503 };
    const c = { name: 'Sydney, Australia', lat: -33.8688, lon: 151.2093 };
    const d = { name: 'New York, United States', lat: 40.7128, lon: -74.006 };

    recordRecentCity(a, storage);
    recordRecentCity(b, storage);
    recordRecentCity(c, storage);
    expect(loadRecentCities(storage)).toEqual([c, b, a]);

    // Picking a 4th evicts the oldest
    recordRecentCity(d, storage);
    expect(loadRecentCities(storage)).toEqual([d, c, b]);

    // Re-picking an existing item moves it to the top without duplicating
    recordRecentCity(b, storage);
    expect(loadRecentCities(storage)).toEqual([b, d, c]);
    expect(JSON.parse(storage.map.get(RECENT_STORAGE_KEY) ?? '[]')).toHaveLength(3);
  });
});

describe('geocode cache (7-day TTL, 30-entry cap)', () => {
  it('returns cached results within 7 days and expires entries older than 7 days', () => {
    const storage = createMemoryStorage();
    const t0 = 1_700_000_000_000;
    const paris = [{ name: 'Paris, France', lat: 48.8566, lon: 2.3522 }];

    setCachedGeocode('  Paris  ', paris, storage, t0);

    // Case- and whitespace-insensitive hit within TTL
    expect(getCachedGeocode('paris', storage, t0 + GEOCODE_CACHE_TTL_MS - 1_000)).toEqual(paris);

    // Expired just past 7 days
    expect(getCachedGeocode('paris', storage, t0 + GEOCODE_CACHE_TTL_MS + 1)).toBeNull();
  });

  it('caps cache at 30 entries with LRU eviction', () => {
    const storage = createMemoryStorage();
    const t0 = 1_700_000_000_000;

    for (let i = 1; i <= 35; i += 1) {
      setCachedGeocode(
        `city-${i}`,
        [{ name: `City ${i}`, lat: i, lon: i }],
        storage,
        t0 + i * 1000,
      );
    }

    const raw = JSON.parse(storage.map.get(GEOCODE_CACHE_STORAGE_KEY) ?? '[]') as unknown[];
    expect(raw).toHaveLength(GEOCODE_CACHE_MAX_ENTRIES);

    // Oldest 5 evicted, newest 30 retained
    expect(getCachedGeocode('city-1', storage, t0 + 40_000)).toBeNull();
    expect(getCachedGeocode('city-5', storage, t0 + 40_000)).toBeNull();
    expect(getCachedGeocode('city-6', storage, t0 + 40_000)).toEqual([
      { name: 'City 6', lat: 6, lon: 6 },
    ]);
    expect(getCachedGeocode('city-35', storage, t0 + 40_000)).toEqual([
      { name: 'City 35', lat: 35, lon: 35 },
    ]);
  });
});

describe('searchPlaces network, caching, and 1 s spacing', () => {
  beforeEach(() => {
    resetGeocodeRateLimit();
  });

  it('builds the keyless jsonv2 Nominatim URL with limit=5', () => {
    const url = new URL(buildNominatimSearchUrl('New York, US'));
    expect(url.origin + url.pathname).toBe('https://nominatim.openstreetmap.org/search');
    expect(url.searchParams.get('format')).toBe('jsonv2');
    expect(url.searchParams.get('limit')).toBe('5');
    expect(url.searchParams.get('q')).toBe('New York, US');
  });

  it('caches hits and avoids network calls on repeat queries', async () => {
    const storage = createMemoryStorage();
    let now = 10_000;
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            name: 'Tokyo',
            display_name: 'Tokyo, Japan',
            lat: '35.6762',
            lon: '139.6503',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const first = await searchPlaces('Tokyo', {
      fetchFn,
      storage,
      nowFn: () => now,
      sleepFn: async (ms) => {
        now += ms;
      },
    });
    expect(first).toEqual([{ name: 'Tokyo, Japan', lat: 35.6762, lon: 139.6503 }]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    // Ensure simple GET with no custom headers
    const fetchInit = fetchFn.mock.calls[0]?.[1];
    expect(fetchInit?.headers).toBeUndefined();

    // Repeat query hits cache with zero extra network requests
    now += 50;
    const second = await searchPlaces('  tokyo ', {
      fetchFn,
      storage,
      nowFn: () => now,
      sleepFn: async (ms) => {
        now += ms;
      },
    });
    expect(second).toEqual(first);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('enforces module-level minimum 1 s spacing between actual network requests', async () => {
    const storage = createMemoryStorage();
    let now = 5_000;
    const requestTimes: number[] = [];
    const sleepCalls: number[] = [];

    const fetchFn = vi.fn<typeof fetch>(async () => {
      requestTimes.push(now);
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const sleepFn = async (ms: number) => {
      sleepCalls.push(ms);
      now += ms;
    };

    await searchPlaces('alpha', { fetchFn, storage, nowFn: () => now, sleepFn });
    // Second request arrives only 250 ms later
    now += 250;
    await searchPlaces('beta', { fetchFn, storage, nowFn: () => now, sleepFn });
    // Third request arrives 1,500 ms later (no wait needed)
    now += 1_500;
    await searchPlaces('gamma', { fetchFn, storage, nowFn: () => now, sleepFn });

    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(sleepCalls).toEqual([750]);
    expect(requestTimes[1] - requestTimes[0]).toBeGreaterThanOrEqual(GEOCODE_MIN_SPACING_MS);
    expect(requestTimes[2] - requestTimes[1]).toBeGreaterThanOrEqual(GEOCODE_MIN_SPACING_MS);
  });

  it('throws GeocodeFetchError on non-200 HTTP responses and GeocodeParseError on malformed bodies', async () => {
    const storage = createMemoryStorage();
    let now = 20_000;
    const sleepFn = async (ms: number) => {
      now += ms;
    };

    const failFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('Service unavailable', { status: 503 }));
    await expect(
      searchPlaces('Rome', { fetchFn: failFetch, storage, nowFn: () => now, sleepFn }),
    ).rejects.toThrow(GeocodeFetchError);

    const malformedFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ error: 'blocked' }), { status: 200 }));
    await expect(
      searchPlaces('Madrid', { fetchFn: malformedFetch, storage, nowFn: () => now, sleepFn }),
    ).rejects.toThrow(GeocodeParseError);

    // Neither failed response was cached
    expect(getCachedGeocode('Rome', storage, now)).toBeNull();
    expect(getCachedGeocode('Madrid', storage, now)).toBeNull();
  });
});
