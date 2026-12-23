import { useEffect, useState } from 'react';

export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/**
 * Returns `0` when `reducedMotion` is active, otherwise returns `normalMs`
 * (clamped to `>= 0` for non-positive or non-finite inputs).
 */
export function getTransitionDurationMs(normalMs: number, reducedMotion: boolean): number {
  if (reducedMotion || !Number.isFinite(normalMs) || normalMs <= 0) {
    return 0;
  }
  return normalMs;
}

/**
 * Computes a linear blend factor in `[0, 1]` for a timed interpolation (e.g. a 1 s
 * correction lerp). Returns `1` immediately when `reducedMotion` is active or when
 * `durationMs <= 0`.
 */
export function getBlendFactor(
  elapsedMs: number,
  durationMs: number,
  reducedMotion: boolean,
): number {
  if (reducedMotion || !Number.isFinite(durationMs) || durationMs <= 0) {
    return 1;
  }
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) {
    return 0;
  }
  if (elapsedMs >= durationMs) {
    return 1;
  }
  return elapsedMs / durationMs;
}

/**
 * Reads the current `prefers-reduced-motion: reduce` media query synchronously.
 * Safely falls back to `false` in SSR/Node environments.
 */
export function readPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/**
 * React hook that tracks `window.matchMedia('(prefers-reduced-motion: reduce)')`
 * and updates live when the user's OS/browser preference changes.
 */
export function usePrefersReducedMotion(): boolean {
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(
    readPrefersReducedMotion,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const mediaQuery = window.matchMedia(REDUCED_MOTION_QUERY);
    setPrefersReducedMotion(mediaQuery.matches);

    const handleChange = (event: MediaQueryListEvent) => {
      setPrefersReducedMotion(event.matches);
    };

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => {
        mediaQuery.removeEventListener('change', handleChange);
      };
    }

    // Fallback for older WebKit/Safari MediaQueryList implementations.
    mediaQuery.addListener(handleChange);
    return () => {
      mediaQuery.removeListener(handleChange);
    };
  }, []);

  return prefersReducedMotion;
}
