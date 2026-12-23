import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  formatAge,
  formatAltitudeKm,
  formatCoordinates,
  formatDistanceKm,
  formatOrbitalSpeed,
} from '../lib/format';
import { haversineDistanceKm } from '../lib/geo';
import { loadHomeCity, saveHomeCity } from '../lib/geocode';
import {
  buildGroundTrack,
  buildRingBuffer,
  ecefToGeodetic,
  geodeticToEcef,
  isNearRingBufferEdge,
  sampleRingBuffer,
  type GroundTrackSample,
} from '../lib/propagate';
import { readPrefersReducedMotion } from '../lib/reducedMotion';
import { getSubSolarPoint, type SubSolarPoint } from '../lib/sunlight';
import {
  fetchLiveFix,
  LiveFixFetchError,
  loadStoredFix,
  saveStoredFix,
} from './fix';
import {
  computeResumePollDelayMs,
  createInitialLiveState,
  getServerNowSec,
  reduce,
  resolveActiveCorrection,
} from './reducer';
import {
  fetchCelesTrakTle,
  getMsUntilTleRefresh,
  isTleRefreshDue,
  loadStoredTle,
  saveStoredTle,
  TLE_REFRESH_MS,
  TLE_RETRY_MS,
} from './tle';
import type {
  HomeCity,
  IssPositionSample,
  LiveFix,
  LiveIssState,
  LiveStatus,
  StoredTle,
} from './types';

const GROUND_TRACK_REFRESH_MS = 2 * 60 * 1000; // 2 minutes
const HUD_TICK_MS = 1_000; // 1 Hz
const RING_BUFFER_RESEED_MARGIN_SEC = 60;

export interface UseLiveIssOptions {
  /** Disables 1 s correction blends in favor of instant snaps when reduced motion is preferred. */
  readonly reducedMotion?: boolean;
}

export interface LiveTelemetrySnapshot {
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly altitudeKm: number | null;
  readonly orbitalSpeedKmh: number | null;
  readonly distanceKm: number | null;
  readonly status: LiveStatus;
  readonly fixAgeSec: number | null;
  readonly issDesaturated: boolean;
  readonly statusText: string | null;
  readonly statusDetail: string | null;
  readonly liveSummary: string;
}

export interface UseLiveIssResult {
  /** Currently active TLE (hydrated synchronously from `localStorage` if available). */
  readonly tle: StoredTle | null;
  /** Most recent live fix (hydrated from `iss.fix.v1` or received from `wheretheiss.at`). */
  readonly fix: LiveFix | null;
  /** Active home city (`iss.home.v1`), defaulting to London on first visit or `null` when cleared. */
  readonly home: HomeCity | null;
  /** Update or clear the persisted home city; resets distance to `null` until the next 1 Hz tick. */
  readonly setHome: (city: HomeCity | null) => void;
  /** Current connection / staleness status. */
  readonly status: LiveStatus;
  /** 1 Hz telemetry snapshot for the HUD readouts and status badge. */
  readonly telemetry: LiveTelemetrySnapshot;
  /** Propagated ±45 min ground track (46 points), recomputed on TLE/snap and every ~2 min. */
  readonly groundTrack: ReadonlyArray<GroundTrackSample>;
  /** Sub-solar point for orienting the globe's directional sunlight. */
  readonly subSolar: SubSolarPoint;
  /**
   * Imperative 60 fps sampler for the globe rAF loop — reads from the 601-sample
   * ECEF ring buffer ref with zero React state updates per frame.
   */
  readonly getSampleAt: (nowSec?: number) => IssPositionSample | null;
}

function readInitialHidden(): boolean {
  return typeof document !== 'undefined' ? document.hidden : false;
}

function readInitialOnline(): boolean {
  return typeof navigator !== 'undefined' ? navigator.onLine : true;
}

function fixToPositionSample(fix: LiveFix): IssPositionSample {
  return {
    lat: fix.lat,
    lon: fix.lon,
    altKm: fix.altKm,
    ecef: geodeticToEcef({ lat: fix.lat, lon: fix.lon, altKm: fix.altKm }),
    ahead: null,
  };
}

interface StatusPresentation {
  readonly statusText: string | null;
  readonly statusDetail: string | null;
  readonly summaryPhrase: string;
}

function describeLiveStatus(
  status: LiveStatus,
  ageSec: number | null,
): StatusPresentation {
  switch (status) {
    case 'connecting':
      return {
        statusText: 'Connecting…',
        statusDetail: null,
        summaryPhrase: 'Status: Connecting.',
      };
    case 'live':
      return {
        statusText: null,
        statusDetail: null,
        summaryPhrase: 'Status: Live.',
      };
    case 'stale': {
      const age = formatAge(ageSec);
      return {
        statusText: `Updated ${age} ago`,
        statusDetail: null,
        summaryPhrase: `Status: Updated ${age} ago.`,
      };
    }
    case 'lastKnown': {
      const age = formatAge(ageSec);
      return {
        statusText: `Last known · ${age} ago`,
        statusDetail: 'Reconnecting…',
        summaryPhrase: `Status: Last known, ${age} ago. Reconnecting.`,
      };
    }
    case 'frozen':
      return {
        statusText: 'Data too old — retrying',
        statusDetail: null,
        summaryPhrase: 'Status: Data too old — retrying.',
      };
  }
}

function buildLiveSummary(params: {
  latitude: number | null;
  longitude: number | null;
  altitudeKm: number | null;
  orbitalSpeedKmh: number | null;
  distanceKm: number | null;
  home: HomeCity | null;
  status: LiveStatus;
  statusPhrase: string;
}): string {
  const {
    latitude,
    longitude,
    altitudeKm,
    orbitalSpeedKmh,
    distanceKm,
    home,
    status,
    statusPhrase,
  } = params;

  if (latitude === null || longitude === null) {
    return status === 'connecting'
      ? 'ISS Live Tracker: Connecting…'
      : 'ISS Live Tracker: Waiting for telemetry.';
  }

  const coords = formatCoordinates(latitude, longitude);
  const alt = formatAltitudeKm(altitudeKm);
  const speed = formatOrbitalSpeed(orbitalSpeedKmh);
  const distancePhrase =
    home && distanceKm !== null
      ? `, ${formatDistanceKm(distanceKm)} from ${home.name}`
      : '';

  return `ISS at ${coords}, altitude ${alt}, orbital speed ${speed}${distancePhrase}. ${statusPhrase}`;
}

function computeSubSolarForState(state: LiveIssState, nowMs: number): SubSolarPoint {
  if (
    state.status === 'live' &&
    state.fix &&
    state.fix.solarLat !== undefined &&
    state.fix.solarLon !== undefined
  ) {
    return { lat: state.fix.solarLat, lon: state.fix.solarLon };
  }

  const serverNowMs = getServerNowSec(nowMs, state.clockOffsetSec) * 1000;
  return getSubSolarPoint(new Date(serverNowMs));
}

function computeGroundTrackForState(
  state: LiveIssState,
  nowMs: number,
): ReadonlyArray<GroundTrackSample> {
  if (!state.satrec) return [];
  const serverNowSec = getServerNowSec(nowMs, state.clockOffsetSec);
  const correction =
    state.status === 'lastKnown' || state.status === 'frozen' ? null : state.correctionEcef;
  return buildGroundTrack(state.satrec, serverNowSec, correction);
}

function sampleStateAt(
  stateRef: { current: LiveIssState },
  nowSec: number,
): IssPositionSample | null {
  const state = stateRef.current;
  const nowMs = nowSec * 1000;
  const serverNowSec = getServerNowSec(nowMs, state.clockOffsetSec);

  // Frozen (>24 h since last fix): marker freezes at the last known position.
  if (state.status === 'frozen') {
    return state.fix ? fixToPositionSample(state.fix) : null;
  }

  let buffer = state.buffer;
  if (buffer) {
    if (isNearRingBufferEdge(buffer, serverNowSec, RING_BUFFER_RESEED_MARGIN_SEC)) {
      buffer = buildRingBuffer(buffer.satrec, serverNowSec);
      stateRef.current = { ...state, buffer };
    }

    // During `lastKnown`, propagation continues unanchored on the cached TLE.
    const correction =
      state.status === 'lastKnown'
        ? null
        : resolveActiveCorrection(state.correctionEcef, state.correctionBlend, nowMs);

    const sample = sampleRingBuffer(buffer, serverNowSec, correction);
    if (sample) {
      return {
        lat: sample.lat,
        lon: sample.lon,
        altKm: sample.altKm,
        ecef: sample.ecef,
        ahead: sample.forwardEcef ? ecefToGeodetic(sample.forwardEcef) : null,
      };
    }
  }

  return state.fix ? fixToPositionSample(state.fix) : null;
}

function buildTelemetrySnapshot(
  stateRef: { current: LiveIssState },
  nowMs: number,
  previousSummary: string | null,
  allowSummaryUpdate: boolean,
  distancePendingTick: boolean,
): LiveTelemetrySnapshot {
  const state = stateRef.current;
  const sample = sampleStateAt(stateRef, nowMs / 1000);
  const serverNowSec = getServerNowSec(nowMs, state.clockOffsetSec);
  const fixAgeSec = state.fix ? Math.max(0, serverNowSec - state.fix.timestamp) : null;

  const latitude = sample ? sample.lat : (state.fix?.lat ?? null);
  const longitude = sample ? sample.lon : (state.fix?.lon ?? null);
  const altitudeKm = sample ? sample.altKm : (state.fix?.altKm ?? null);
  const orbitalSpeedKmh = state.fix ? state.fix.velocityKmh : null;
  const distanceKm =
    !distancePendingTick && state.home && latitude !== null && longitude !== null
      ? haversineDistanceKm(
          { lat: state.home.lat, lon: state.home.lon },
          { lat: latitude, lon: longitude },
        )
      : null;

  const { statusText, statusDetail, summaryPhrase } = describeLiveStatus(state.status, fixAgeSec);
  const issDesaturated = state.status === 'lastKnown' || state.status === 'frozen';

  const liveSummary =
    allowSummaryUpdate || previousSummary === null
      ? buildLiveSummary({
          latitude,
          longitude,
          altitudeKm,
          orbitalSpeedKmh,
          distanceKm,
          home: state.home,
          status: state.status,
          statusPhrase: summaryPhrase,
        })
      : previousSummary;

  return {
    latitude,
    longitude,
    altitudeKm,
    orbitalSpeedKmh,
    distanceKm,
    status: state.status,
    fixAgeSec,
    issDesaturated,
    statusText,
    statusDetail,
    liveSummary,
  };
}

export function useLiveIss(options?: UseLiveIssOptions): UseLiveIssResult {
  const reducedMotionRef = useRef<boolean>(
    options?.reducedMotion ?? readPrefersReducedMotion(),
  );
  reducedMotionRef.current = options?.reducedMotion ?? readPrefersReducedMotion();

  // Hydrate cached TLE and last fix synchronously on first render so initial paint
  // immediately displays cached telemetry as `lastKnown` (or `frozen` if >24 h old).
  const initialNowRef = useRef<number>(0);
  const stateRef = useRef<LiveIssState | null>(null);
  if (stateRef.current === null) {
    const nowMs = Date.now();
    initialNowRef.current = nowMs;
    const baseState = createInitialLiveState({
      hidden: readInitialHidden(),
      online: readInitialOnline(),
    });
    stateRef.current = reduce(baseState, {
      type: 'hydrate',
      tle: loadStoredTle(),
      fix: loadStoredFix(),
      home: loadHomeCity(),
      nowMs,
    });
  }
  const ensuredStateRef = stateRef as { current: LiveIssState };
  const distancePendingTickRef = useRef<boolean>(false);

  const [tle, setTle] = useState<StoredTle | null>(() => ensuredStateRef.current.tle);
  const [fix, setFix] = useState<LiveFix | null>(() => ensuredStateRef.current.fix);
  const [home, setHomeState] = useState<HomeCity | null>(() => ensuredStateRef.current.home);
  const [groundTrack, setGroundTrack] = useState<ReadonlyArray<GroundTrackSample>>(() =>
    computeGroundTrackForState(ensuredStateRef.current, initialNowRef.current),
  );
  const [subSolar, setSubSolar] = useState<SubSolarPoint>(() =>
    computeSubSolarForState(ensuredStateRef.current, initialNowRef.current),
  );
  const [telemetry, setTelemetry] = useState<LiveTelemetrySnapshot>(() =>
    buildTelemetrySnapshot(ensuredStateRef, initialNowRef.current, null, true, false),
  );

  const syncUiFromState = useCallback(
    (nowMs: number, updateLiveSummary: boolean) => {
      setTelemetry((prev) =>
        buildTelemetrySnapshot(
          ensuredStateRef,
          nowMs,
          prev.liveSummary,
          updateLiveSummary,
          distancePendingTickRef.current,
        ),
      );

      const nextSubSolar = computeSubSolarForState(ensuredStateRef.current, nowMs);
      setSubSolar((prev) =>
        Math.abs(prev.lat - nextSubSolar.lat) > 0.01 ||
        Math.abs(prev.lon - nextSubSolar.lon) > 0.01
          ? nextSubSolar
          : prev,
      );
    },
    [ensuredStateRef],
  );

  const setHome = useCallback(
    (nextHome: HomeCity | null) => {
      saveHomeCity(nextHome);
      ensuredStateRef.current = reduce(ensuredStateRef.current, {
        type: 'home',
        home: nextHome,
      });
      setHomeState(nextHome);
      // Reset displayed distance to `—` (`null`) immediately until the next 1 Hz tick.
      distancePendingTickRef.current = nextHome !== null;
      setTelemetry((prev) => ({
        ...prev,
        distanceKm: null,
      }));
    },
    [ensuredStateRef],
  );

  // 1 Hz UI ticker: updates lat/lon, altitude, orbital speed, distance, staleness badge, and aria-live summary.
  useEffect(() => {
    const timerId = window.setInterval(() => {
      const nowMs = Date.now();
      distancePendingTickRef.current = false;
      ensuredStateRef.current = reduce(ensuredStateRef.current, { type: 'tick', nowMs });
      syncUiFromState(nowMs, true);
    }, HUD_TICK_MS);

    return () => {
      window.clearInterval(timerId);
    };
  }, [ensuredStateRef, syncUiFromState]);

  // Periodically refresh the ±45 min ground track every 2 minutes (not per frame).
  useEffect(() => {
    if (!tle) return;

    const timerId = window.setInterval(() => {
      setGroundTrack(computeGroundTrackForState(ensuredStateRef.current, Date.now()));
    }, GROUND_TRACK_REFRESH_MS);

    return () => {
      window.clearInterval(timerId);
    };
  }, [tle, ensuredStateRef]);

  // CelesTrak TLE fetch lifecycle:
  // - Refetch immediately only when missing or >= 2 h since `fetchedAt`.
  // - On any non-200 or network error, keep cached TLE and retry in 15 min.
  // - On success, persist under `iss.tle.v1` and schedule next refresh in 2 h.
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
        const nowMs = Date.now();
        saveStoredTle(fresh);
        ensuredStateRef.current = reduce(ensuredStateRef.current, {
          type: 'tle',
          tle: fresh,
          nowMs,
          reducedMotion: reducedMotionRef.current,
        });
        setTle(fresh);
        setGroundTrack(computeGroundTrackForState(ensuredStateRef.current, nowMs));
        syncUiFromState(nowMs, false);
        schedule(TLE_REFRESH_MS);
      } catch {
        if (cancelled) return;
        schedule(TLE_RETRY_MS);
      }
    };

    const initialTle = ensuredStateRef.current.tle;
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
  }, [ensuredStateRef, syncUiFromState]);

  // Live fix polling loop (`wheretheiss.at`):
  // - One in-flight fetch on a `setTimeout` chain measured from completion.
  // - Pauses when `document.hidden` or `!navigator.onLine`.
  // - Resumes immediately on `visibilitychange`/`online` if >= 5 s since last request.
  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    let timerId: number | undefined;
    let activeController: AbortController | null = null;
    let lastPollActivityAtMs: number | null = ensuredStateRef.current.lastPollCompletedAt;

    const clearTimer = () => {
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        timerId = undefined;
      }
    };

    const canPollNow = () => !ensuredStateRef.current.hidden && ensuredStateRef.current.online;

    const schedulePoll = (delayMs: number) => {
      if (cancelled || !canPollNow() || inFlight) return;
      clearTimer();
      timerId = window.setTimeout(() => {
        timerId = undefined;
        void runPoll();
      }, Math.max(0, delayMs));
    };

    const runPoll = async () => {
      if (cancelled || inFlight || !canPollNow()) return;

      inFlight = true;
      lastPollActivityAtMs = Date.now();
      const controller = new AbortController();
      activeController = controller;

      try {
        const result = await fetchLiveFix(controller.signal);
        if (cancelled) return;

        const prevState = ensuredStateRef.current;
        const nextState = reduce(prevState, {
          type: 'fix',
          fix: result.fix,
          requestStartMs: result.requestStartMs,
          responseEndMs: result.responseEndMs,
          rateRemaining: result.rateRemaining,
          reducedMotion: reducedMotionRef.current,
        });
        ensuredStateRef.current = nextState;
        lastPollActivityAtMs = result.responseEndMs;

        if (nextState.fix !== prevState.fix && nextState.fix) {
          saveStoredFix(nextState.fix);
          setFix(nextState.fix);

          // Recompute ground track on first live fix, staleness recovery, or >30 km snap.
          const wasSnap = nextState.correctionEcef !== null && nextState.correctionBlend === null;
          if (!prevState.hasLiveFixThisSession || prevState.status !== nextState.status || wasSnap) {
            setGroundTrack(computeGroundTrackForState(nextState, result.responseEndMs));
          }
        }

        syncUiFromState(result.responseEndMs, false);
      } catch (err) {
        if (cancelled) return;
        const nowMs = Date.now();
        lastPollActivityAtMs = nowMs;

        const fetchErr = err instanceof LiveFixFetchError ? err : null;
        ensuredStateRef.current = reduce(ensuredStateRef.current, {
          type: 'error',
          nowMs,
          httpStatus: fetchErr?.httpStatus,
          retryAfterMs: fetchErr?.retryAfterMs ?? null,
          rateRemaining: fetchErr?.rateRemaining ?? null,
        });
        syncUiFromState(nowMs, false);
      } finally {
        inFlight = false;
        activeController = null;
        if (!cancelled && canPollNow()) {
          schedulePoll(ensuredStateRef.current.backoffMs);
        }
      }
    };

    const handleVisibilityChange = () => {
      const nowMs = Date.now();
      const hidden = document.hidden;
      const nextState = reduce(ensuredStateRef.current, {
        type: 'visibility',
        hidden,
        nowMs,
      });
      ensuredStateRef.current = nextState;

      if (hidden) {
        clearTimer();
      } else {
        syncUiFromState(nowMs, false);
        if (canPollNow() && !inFlight) {
          schedulePoll(
            computeResumePollDelayMs(lastPollActivityAtMs, nowMs, nextState.backoffMs),
          );
        }
      }
    };

    const handleOnline = () => {
      const nowMs = Date.now();
      const nextState = reduce(ensuredStateRef.current, {
        type: 'online',
        online: true,
        nowMs,
      });
      ensuredStateRef.current = nextState;
      syncUiFromState(nowMs, false);
      if (canPollNow() && !inFlight) {
        schedulePoll(
          computeResumePollDelayMs(lastPollActivityAtMs, nowMs, nextState.backoffMs),
        );
      }
    };

    const handleOffline = () => {
      const nowMs = Date.now();
      ensuredStateRef.current = reduce(ensuredStateRef.current, {
        type: 'online',
        online: false,
        nowMs,
      });
      clearTimer();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    if (canPollNow()) {
      void runPoll();
    }

    return () => {
      cancelled = true;
      clearTimer();
      activeController?.abort();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [ensuredStateRef, syncUiFromState]);

  // Imperative 60 fps position sampler: zero React state updates per frame.
  const getSampleAt = useCallback(
    (nowSec = Date.now() / 1000): IssPositionSample | null =>
      sampleStateAt(ensuredStateRef, nowSec),
    [ensuredStateRef],
  );

  return useMemo(
    () => ({
      tle,
      fix,
      home,
      setHome,
      status: telemetry.status,
      telemetry,
      groundTrack,
      subSolar,
      getSampleAt,
    }),
    [tle, fix, home, setHome, telemetry, groundTrack, subSolar, getSampleAt],
  );
}
