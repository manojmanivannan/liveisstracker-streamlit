import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildGroundTrack,
  buildRingBuffer,
  createSatrec,
  ecefToGeodetic,
  isNearRingBufferEdge,
  sampleRingBuffer,
  type EcefKm,
  type GroundTrackSample,
  type RingBuffer,
  type SatRec,
} from '../lib/propagate';
import { getSubSolarPoint } from '../lib/sunlight';
import {
  fetchCelesTrakTle,
  getMsUntilTleRefresh,
  isTleRefreshDue,
  loadStoredTle,
  saveStoredTle,
  TLE_REFRESH_MS,
  TLE_RETRY_MS,
} from './tle';
import type { IssPositionSample, StoredTle } from './types';

const GROUND_TRACK_REFRESH_MS = 2 * 60 * 1000; // 2 minutes
const SUB_SOLAR_REFRESH_MS = 60 * 1000; // 1 minute
const RING_BUFFER_RESEED_MARGIN_SEC = 60;

export interface SubSolarCoords {
  readonly lat: number;
  readonly lng: number;
}

export interface UseLiveIssResult {
  /** Currently active TLE (hydrated synchronously from `localStorage` if available). */
  readonly tle: StoredTle | null;
  /** Propagated ±45 min ground track (46 points), recomputed on TLE change and every ~2 min. */
  readonly groundTrack: ReadonlyArray<GroundTrackSample>;
  /** Sub-solar point for orienting the globe's directional sunlight. */
  readonly subSolar: SubSolarCoords;
  /**
   * Imperative 60 fps sampler for the globe rAF loop — reads from the 601-sample
   * ECEF ring buffer ref with zero React state updates per frame.
   */
  readonly getSampleAt: (nowSec?: number) => IssPositionSample | null;
}

function computeSubSolarNow(): SubSolarCoords {
  const { lat, lon } = getSubSolarPoint(new Date());
  return { lat, lng: lon };
}

export function useLiveIss(): UseLiveIssResult {
  // Hydrate cached TLE synchronously so propagation starts immediately on load.
  const [tle, setTle] = useState<StoredTle | null>(() => loadStoredTle());

  // Mutable refs for 60 fps propagation (never trigger per-frame React renders).
  const satrecRef = useRef<SatRec | null>(null);
  const ringBufferRef = useRef<RingBuffer | null>(null);
  // Additive ECEF correction offset (populated by live-fix polling in Ticket #17).
  const correctionEcefRef = useRef<EcefKm | null>(null);

  // Initialize satrec & ring buffer synchronously on first render if a cached TLE exists.
  const initializedRef = useRef(false);
  if (!initializedRef.current) {
    initializedRef.current = true;
    if (tle) {
      const satrec = createSatrec(tle.line1, tle.line2);
      satrecRef.current = satrec;
      ringBufferRef.current = buildRingBuffer(satrec, Date.now() / 1000);
    }
  }

  const [groundTrack, setGroundTrack] = useState<ReadonlyArray<GroundTrackSample>>(() => {
    if (!satrecRef.current) return [];
    return buildGroundTrack(satrecRef.current, Date.now() / 1000, correctionEcefRef.current);
  });

  const [subSolar, setSubSolar] = useState<SubSolarCoords>(() => computeSubSolarNow());

  // Rebuild satrec, ring buffer, and ground track whenever a new TLE arrives.
  const activeTleKey = tle ? `${tle.line1}\n${tle.line2}` : null;
  const lastBuiltTleKeyRef = useRef<string | null>(activeTleKey);

  useEffect(() => {
    if (!tle || !activeTleKey) return;
    if (lastBuiltTleKeyRef.current === activeTleKey && satrecRef.current) return;

    lastBuiltTleKeyRef.current = activeTleKey;
    const nowSec = Date.now() / 1000;
    const satrec = createSatrec(tle.line1, tle.line2);
    satrecRef.current = satrec;
    ringBufferRef.current = buildRingBuffer(satrec, nowSec);
    setGroundTrack(buildGroundTrack(satrec, nowSec, correctionEcefRef.current));
  }, [tle, activeTleKey]);

  // Periodically refresh the ±45 min ground track every 2 minutes (not per frame).
  useEffect(() => {
    if (!tle) return;

    const timerId = window.setInterval(() => {
      const satrec = satrecRef.current;
      if (!satrec) return;
      setGroundTrack(buildGroundTrack(satrec, Date.now() / 1000, correctionEcefRef.current));
    }, GROUND_TRACK_REFRESH_MS);

    return () => {
      window.clearInterval(timerId);
    };
  }, [tle]);

  // Periodically update sub-solar coordinates for day/night directional light.
  useEffect(() => {
    const timerId = window.setInterval(() => {
      setSubSolar(computeSubSolarNow());
    }, SUB_SOLAR_REFRESH_MS);

    return () => {
      window.clearInterval(timerId);
    };
  }, []);

  // CelesTrak TLE fetch lifecycle:
  // - Refetch immediately only when missing or >= 2 h since `fetchedAt`.
  // - On any non-200 or network error, keep cached TLE and retry in 15 min.
  // - On success, persist under `iss.tle.v1` and schedule next refresh in 2 h.
  const initialTleRef = useRef<StoredTle | null>(tle);

  useEffect(() => {
    let cancelled = false;
    let timerId: number | undefined;
    let activeController: AbortController | null = null;

    const schedule = (delayMs: number) => {
      if (cancelled) return;
      timerId = window.setTimeout(() => {
        void runFetch();
      }, delayMs);
    };

    const runFetch = async () => {
      if (cancelled) return;
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;

      try {
        const fresh = await fetchCelesTrakTle(controller.signal);
        if (cancelled) return;
        saveStoredTle(fresh);
        setTle(fresh);
        schedule(TLE_REFRESH_MS);
      } catch {
        if (cancelled) return;
        // Retain any cached TLE and retry in 15 min per CelesTrak usage policy.
        schedule(TLE_RETRY_MS);
      }
    };

    const initialTle = initialTleRef.current;
    if (isTleRefreshDue(initialTle, Date.now())) {
      void runFetch();
    } else {
      schedule(getMsUntilTleRefresh(initialTle, Date.now()));
    }

    return () => {
      cancelled = true;
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
      }
      activeController?.abort();
    };
  }, []);

  // Imperative 60 fps position sampler: auto-reseeds ring buffer before edge exit.
  const getSampleAt = useCallback((nowSec = Date.now() / 1000): IssPositionSample | null => {
    let buffer = ringBufferRef.current;
    if (!buffer) return null;

    if (isNearRingBufferEdge(buffer, nowSec, RING_BUFFER_RESEED_MARGIN_SEC)) {
      buffer = buildRingBuffer(buffer.satrec, nowSec);
      ringBufferRef.current = buffer;
    }

    const sample = sampleRingBuffer(buffer, nowSec, correctionEcefRef.current);
    if (!sample) return null;

    return {
      lat: sample.lat,
      lon: sample.lon,
      altKm: sample.altKm,
      ecef: sample.ecef,
      ahead: sample.forwardEcef ? ecefToGeodetic(sample.forwardEcef) : null,
    };
  }, []);

  return useMemo(
    () => ({
      tle,
      groundTrack,
      subSolar,
      getSampleAt,
    }),
    [tle, groundTrack, subSolar, getSampleAt],
  );
}
