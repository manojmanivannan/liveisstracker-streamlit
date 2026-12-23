import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  formatAge,
  formatDurationMinutes,
  formatPassDate,
  formatTimeHHMM,
} from '../lib/format';
import type { HomeCity, StoredTle } from '../live/types';
import {
  DEFAULT_HORIZON_DAYS,
  DEFAULT_MAX_PASSES,
  DEFAULT_MIN_ELEVATION_DEG,
} from '../passes/findPasses';
import { findPassesCached } from '../passes/passCache';
import type { Pass } from '../passes/types';

const DESKTOP_MEDIA_QUERY = '(min-width: 768px)';
const NOW_REFRESH_MS = 30_000;
const TLE_WARN_AGE_SEC = 2 * 3_600;
const TLE_TOO_OLD_AGE_SEC = 24 * 3_600;

type PassPanelPhase = 'no-home' | 'computing' | 'ready' | 'error';
type TleAgeTier = 'none' | 'fresh' | 'warn' | 'tooOld';

export interface PassPanelProps {
  readonly tle: StoredTle | null;
  readonly home: HomeCity | null;
}

function readIsDesktop(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(readIsDesktop);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia(DESKTOP_MEDIA_QUERY);
    const onChange = (event: MediaQueryListEvent) => setIsDesktop(event.matches);
    setIsDesktop(mql.matches);
    mql.addEventListener('change', onChange);
    return () => {
      mql.removeEventListener('change', onChange);
    };
  }, []);

  return isDesktop;
}

function resolveViewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function ChevronIcon({ direction }: { readonly direction: 'up' | 'down' }) {
  return (
    <svg
      className={`pass-chevron${direction === 'up' ? ' pass-chevron--up' : ''}`}
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}

export function PassPanel({ tle, home }: PassPanelProps) {
  const bodyId = useId();
  const isDesktop = useIsDesktop();
  const timeZone = useMemo(resolveViewerTimeZone, []);

  // Desktop (>=768px) expanded by default; phone (<768px) collapsed to 1 row by default.
  const [desktopExpanded, setDesktopExpanded] = useState(true);
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const [phase, setPhase] = useState<PassPanelPhase>(() =>
    home ? 'computing' : 'no-home',
  );
  const [passes, setPasses] = useState<readonly Pass[]>([]);
  const [retryCount, setRetryCount] = useState(0);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Periodically refresh current clock for TLE age and Today/Tomorrow date labels.
  useEffect(() => {
    const timerId = window.setInterval(() => {
      setNowMs(Date.now());
    }, NOW_REFRESH_MS);
    return () => {
      window.clearInterval(timerId);
    };
  }, []);

  // Collapse mobile sheet on Escape for keyboard users.
  useEffect(() => {
    if (isDesktop || !mobileExpanded) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileExpanded(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isDesktop, mobileExpanded]);

  // Defer pass search until after first paint; reset immediately when home city or TLE changes.
  const homeLat = home?.lat ?? null;
  const homeLon = home?.lon ?? null;

  useEffect(() => {
    if (homeLat === null || homeLon === null) {
      setPasses([]);
      setPhase('no-home');
      return;
    }

    setPasses([]);
    setPhase('computing');

    if (!tle) {
      return;
    }

    let cancelled = false;
    let timeoutId: number | undefined;
    const frameId = window.requestAnimationFrame(() => {
      timeoutId = window.setTimeout(() => {
        if (cancelled) return;
        try {
          const computeNow = Date.now();
          const computed = findPassesCached({
            tle: {
              line1: tle.line1,
              line2: tle.line2,
              epoch: tle.epoch,
            },
            observer: { lat: homeLat, lon: homeLon },
            from: new Date(computeNow),
            horizonDays: DEFAULT_HORIZON_DAYS,
            minElevationDeg: DEFAULT_MIN_ELEVATION_DEG,
            maxPasses: DEFAULT_MAX_PASSES,
            visibleOnly: true,
          });
          if (cancelled) return;
          setNowMs(computeNow);
          setPasses(computed);
          setPhase('ready');
        } catch {
          if (cancelled) return;
          setPasses([]);
          setPhase('error');
        }
      }, 0);
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frameId);
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [tle, homeLat, homeLon, retryCount]);

  const handleRetry = useCallback(() => {
    setRetryCount((n) => n + 1);
  }, []);

  const handleToggleExpanded = useCallback(() => {
    if (isDesktop) {
      setDesktopExpanded((prev) => !prev);
    } else {
      setMobileExpanded((prev) => !prev);
    }
  }, [isDesktop]);

  const tleAgeSec = useMemo(() => {
    if (!tle) return null;
    const epochMs = Date.parse(tle.epoch);
    if (!Number.isFinite(epochMs)) return null;
    return Math.max(0, (nowMs - epochMs) / 1000);
  }, [tle, nowMs]);

  const tleAgeTier: TleAgeTier = useMemo(() => {
    if (tleAgeSec === null) return 'none';
    if (tleAgeSec > TLE_TOO_OLD_AGE_SEC) return 'tooOld';
    if (tleAgeSec >= TLE_WARN_AGE_SEC) return 'warn';
    return 'fresh';
  }, [tleAgeSec]);

  const tleAgeLabel = tleAgeSec !== null ? formatAge(tleAgeSec) : null;
  const nowDate = useMemo(() => new Date(nowMs), [nowMs]);
  const isExpanded = isDesktop ? desktopExpanded : mobileExpanded;

  // Collapsed phone single-row summary per SPEC.md §3 & §6:
  // Exact format with passes: `Next visible pass · 07:15 · 61° SW`
  const collapsedSummary = useMemo(() => {
    if (phase === 'no-home') return 'Next visible pass · Pick a home city';
    if (phase === 'computing') return 'Next visible pass · Computing…';
    if (phase === 'error') return 'Next visible pass · Retry';
    if (passes.length === 0) return 'Next visible pass · None in 5 days';
    const next = passes[0];
    return `Next visible pass · ${formatTimeHHMM(next.riseTime, timeZone)} · ${Math.round(next.maxElevationDeg)}° ${next.riseCompass}`;
  }, [phase, passes, timeZone]);

  const headerSubtitle = useMemo(() => {
    if (tleAgeLabel && (tleAgeTier === 'fresh' || tleAgeTier === 'tooOld')) {
      return `Next 5 days · TLE ${tleAgeLabel} old`;
    }
    return 'Next 5 days';
  }, [tleAgeLabel, tleAgeTier]);

  const panelBodyContent = (
    <div id={bodyId} className="pass-panel-body">
      {!isDesktop ? (
        <div className="pass-sheet-meta">
          <div className="pass-meta-line">{headerSubtitle}</div>
          {tleAgeTier === 'warn' && tleAgeLabel ? (
            <p className="pass-tle-warning" role="status">
              TLE {tleAgeLabel} old — times may drift
            </p>
          ) : null}
          <div className="pass-timezone">Times in {timeZone}</div>
        </div>
      ) : null}

      {tleAgeTier === 'tooOld' ? (
        <div className="pass-tle-banner" role="status">
          TLE too old for reliable passes
        </div>
      ) : null}

      {phase === 'no-home' ? (
        <p className="pass-state-message">Pick a home city to see visible passes</p>
      ) : null}

      {phase === 'computing' ? (
        <div className="pass-computing" role="status" aria-live="polite">
          <p className="pass-state-message">Computing passes…</p>
          <div className="pass-skeleton-group" aria-hidden="true">
            <div className="pass-skeleton-row" />
            <div className="pass-skeleton-row" />
            <div className="pass-skeleton-row" />
          </div>
        </div>
      ) : null}

      {phase === 'error' ? (
        <div className="pass-error-state" role="alert">
          <p className="pass-error-text">Couldn&apos;t compute passes — retry</p>
          <button
            type="button"
            className="pass-retry-button"
            onClick={handleRetry}
          >
            Retry
          </button>
        </div>
      ) : null}

      {phase === 'ready' && passes.length === 0 ? (
        <p className="pass-state-message">No visible passes in the next 5 days</p>
      ) : null}

      {phase === 'ready' && passes.length > 0 ? (
        <ol className="pass-list">
          {passes.map((pass) => (
            <li key={pass.riseIso} className="pass-row">
              <div className="pass-row-top">
                <span className="pass-date">
                  {formatPassDate(pass.riseTime, nowDate, timeZone)}
                </span>
                <span className="pass-elevation">
                  {Math.round(pass.maxElevationDeg)}° max
                </span>
              </div>

              <div className="pass-times">
                <span className="pass-time-item">
                  <span className="pass-time-label">Rise</span>{' '}
                  <time dateTime={pass.riseIso}>
                    {formatTimeHHMM(pass.riseTime, timeZone)}
                  </time>
                </span>
                <span className="pass-time-sep" aria-hidden="true">
                  ·
                </span>
                <span className="pass-time-item">
                  <span className="pass-time-label">Peak</span>{' '}
                  <time dateTime={pass.peakIso}>
                    {formatTimeHHMM(pass.peakTime, timeZone)}
                  </time>
                </span>
                <span className="pass-time-sep" aria-hidden="true">
                  ·
                </span>
                <span className="pass-time-item">
                  <span className="pass-time-label">Set</span>{' '}
                  <time dateTime={pass.setIso}>
                    {formatTimeHHMM(pass.setTime, timeZone)}
                  </time>
                </span>
              </div>

              <div className="pass-row-bottom">
                <span className="pass-duration">
                  {formatDurationMinutes(pass.durationSec)}
                </span>
                <span className="pass-direction">from {pass.riseCompass}</span>
              </div>
            </li>
          ))}
        </ol>
      ) : null}

      <footer className="pass-panel-footer">
        <p className="pass-footer-copy">
          Only passes at least 10° high, in a dark sky, with the ISS sunlit are shown.
        </p>
        <p className="pass-footer-accuracy">Times within a minute.</p>
      </footer>
    </div>
  );

  if (isDesktop) {
    return (
      <aside
        className={`pass-panel pass-panel--desktop${desktopExpanded ? '' : ' pass-panel--collapsed'}`}
        aria-label="Visible ISS passes"
      >
        <header className="pass-panel-header">
          <div className="pass-panel-heading-group">
            <h2 className="pass-panel-title">Visible passes</h2>
            <p className="pass-meta-line">{headerSubtitle}</p>
            {tleAgeTier === 'warn' && tleAgeLabel ? (
              <p className="pass-tle-warning" role="status">
                TLE {tleAgeLabel} old — times may drift
              </p>
            ) : null}
            <p className="pass-timezone">Times in {timeZone}</p>
          </div>
          <button
            type="button"
            className="icon-button pass-toggle-button"
            onClick={handleToggleExpanded}
            aria-expanded={desktopExpanded}
            aria-controls={desktopExpanded ? bodyId : undefined}
            aria-label={
              desktopExpanded
                ? 'Collapse visible passes panel'
                : 'Expand visible passes panel'
            }
          >
            <ChevronIcon direction={desktopExpanded ? 'up' : 'down'} />
          </button>
        </header>

        {desktopExpanded ? panelBodyContent : null}
      </aside>
    );
  }

  return (
    <aside
      className={`pass-panel pass-panel--sheet${mobileExpanded ? ' pass-panel--sheet-expanded' : ''}`}
      aria-label="Visible ISS passes"
    >
      <button
        type="button"
        className="pass-sheet-toggle"
        onClick={handleToggleExpanded}
        aria-expanded={mobileExpanded}
        aria-controls={mobileExpanded ? bodyId : undefined}
      >
        <span className="pass-sheet-summary">{collapsedSummary}</span>
        <ChevronIcon direction={mobileExpanded ? 'down' : 'up'} />
      </button>

      {isExpanded ? panelBodyContent : null}
    </aside>
  );
}
