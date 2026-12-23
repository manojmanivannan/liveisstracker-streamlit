import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchWithTimeout, getDefaultStorage } from './browser';

describe('getDefaultStorage', () => {
  it('returns null safely when window.localStorage is unavailable', () => {
    // In Vitest node environment `window` is undefined.
    expect(getDefaultStorage()).toBeNull();
  });
});

describe('fetchWithTimeout', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('performs a simple GET with zero custom headers and returns the response', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(input).toBe('https://example.test/iss');
      expect(init?.headers).toBeUndefined();
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(init?.signal?.aborted).toBe(false);
      return new Response('ok', { status: 200 });
    });

    const res = await fetchWithTimeout(
      'https://example.test/iss',
      5_000,
      undefined,
      fetchMock as unknown as typeof fetch,
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
  });

  it('aborts the request when the timeout elapses', async () => {
    vi.useFakeTimers();

    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new Error('aborted'));
        });
      });
    });

    const promise = fetchWithTimeout(
      'https://example.test/slow',
      1_000,
      undefined,
      fetchMock as unknown as typeof fetch,
    );
    const assertion = expect(promise).rejects.toThrow(/timed out/i);

    await vi.advanceTimersByTimeAsync(1_000);
    await assertion;
  });

  it('forwards external AbortSignal cancellation immediately', async () => {
    const external = new AbortController();
    external.abort(new Error('cancelled by caller'));

    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.signal?.aborted).toBe(true);
      throw init?.signal?.reason ?? new Error('aborted');
    });

    await expect(
      fetchWithTimeout(
        'https://example.test/aborted',
        5_000,
        external.signal,
        fetchMock as unknown as typeof fetch,
      ),
    ).rejects.toThrow('cancelled by caller');
  });
});
