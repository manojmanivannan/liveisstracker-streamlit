import { describe, expect, it } from 'vitest';
import {
  getBlendFactor,
  getTransitionDurationMs,
  readPrefersReducedMotion,
} from './reducedMotion';

describe('reducedMotion helpers', () => {
  describe('getTransitionDurationMs', () => {
    it('returns the normal duration when reduced motion is disabled', () => {
      expect(getTransitionDurationMs(800, false)).toBe(800);
      expect(getTransitionDurationMs(300, false)).toBe(300);
    });

    it('returns 0 when reduced motion is enabled', () => {
      expect(getTransitionDurationMs(800, true)).toBe(0);
      expect(getTransitionDurationMs(300, true)).toBe(0);
    });

    it('clamps zero, negative, and non-finite durations to 0', () => {
      expect(getTransitionDurationMs(0, false)).toBe(0);
      expect(getTransitionDurationMs(-250, false)).toBe(0);
      expect(getTransitionDurationMs(Number.NaN, false)).toBe(0);
      expect(getTransitionDurationMs(Number.POSITIVE_INFINITY, false)).toBe(0);
    });
  });

  describe('getBlendFactor', () => {
    it('returns 1 immediately when reduced motion is enabled', () => {
      expect(getBlendFactor(0, 1000, true)).toBe(1);
      expect(getBlendFactor(250, 1000, true)).toBe(1);
      expect(getBlendFactor(-50, 1000, true)).toBe(1);
    });

    it('interpolates linearly in [0, 1] when reduced motion is disabled', () => {
      expect(getBlendFactor(0, 1000, false)).toBe(0);
      expect(getBlendFactor(250, 1000, false)).toBe(0.25);
      expect(getBlendFactor(500, 1000, false)).toBe(0.5);
      expect(getBlendFactor(1000, 1000, false)).toBe(1);
    });

    it('clamps elapsed times outside [0, durationMs]', () => {
      expect(getBlendFactor(-100, 1000, false)).toBe(0);
      expect(getBlendFactor(1500, 1000, false)).toBe(1);
      expect(getBlendFactor(Number.NaN, 1000, false)).toBe(0);
    });

    it('returns 1 immediately for zero, negative, or non-finite durations', () => {
      expect(getBlendFactor(0, 0, false)).toBe(1);
      expect(getBlendFactor(100, -500, false)).toBe(1);
      expect(getBlendFactor(100, Number.NaN, false)).toBe(1);
    });
  });

  describe('readPrefersReducedMotion', () => {
    it('falls back safely to false in a Node/SSR environment without window', () => {
      expect(readPrefersReducedMotion()).toBe(false);
    });
  });
});
