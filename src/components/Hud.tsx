import type { ReactNode } from 'react';
import {
  formatAltitudeKm,
  formatCoordinates,
  formatDistanceKm,
  formatOrbitalSpeed,
} from '../lib/format';

export type ConnectionBadgeTone = 'connecting' | 'live' | 'stale' | 'lastKnown' | 'frozen';

export interface HudProps {
  latitude?: number | null;
  longitude?: number | null;
  altitudeKm?: number | null;
  orbitalSpeedKmh?: number | null;
  distanceKm?: number | null;
  homeCityName?: string | null;
  statusTone?: ConnectionBadgeTone;
  statusText?: string | null;
  statusDetail?: string | null;
  liveSummary?: string;
  onOpenAbout: () => void;
  children?: ReactNode;
}

export function Hud({
  latitude,
  longitude,
  altitudeKm,
  orbitalSpeedKmh,
  distanceKm,
  homeCityName,
  statusTone = 'connecting',
  statusText = 'Connecting…',
  statusDetail = null,
  liveSummary,
  onOpenAbout,
  children,
}: HudProps) {
  const coords = formatCoordinates(latitude, longitude);
  const altitude = formatAltitudeKm(altitudeKm);
  const orbitalSpeed = formatOrbitalSpeed(orbitalSpeedKmh);
  const distance = formatDistanceKm(distanceKm);
  const distanceLabel = homeCityName ? `Distance to ${homeCityName}` : 'Distance to home city';

  return (
    <section className="hud-card" aria-label="ISS live telemetry">
      <header className="hud-header">
        <div className="hud-title-group">
          <h1 className="hud-title">ISS Live Tracker</h1>
          {statusText || statusDetail ? (
            <div className="status-row">
              {statusText ? (
                <span className={`status-chip status-chip--${statusTone}`}>{statusText}</span>
              ) : null}
              {statusDetail ? <span className="status-detail">{statusDetail}</span> : null}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          className="icon-button"
          onClick={onOpenAbout}
          aria-label="About ISS Live Tracker and data sources"
          title="About"
        >
          ?
        </button>
      </header>

      <dl className="hud-metrics">
        <div className="hud-metric">
          <dt className="hud-label">Latitude / Longitude</dt>
          <dd className="hud-value">{coords}</dd>
        </div>
        <div className="hud-metric">
          <dt className="hud-label">Altitude</dt>
          <dd className="hud-value">{altitude}</dd>
        </div>
        <div className="hud-metric">
          <dt className="hud-label">Orbital speed</dt>
          <dd className="hud-value">{orbitalSpeed}</dd>
        </div>
        <div className="hud-metric">
          <dt className="hud-label">{distanceLabel}</dt>
          <dd className="hud-value">{distance}</dd>
        </div>
      </dl>

      {children ? <div className="hud-extra">{children}</div> : null}

      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {liveSummary ??
          (statusText
            ? `ISS Live Tracker: ${statusText}`
            : `ISS at ${coords}, altitude ${altitude}, orbital speed ${orbitalSpeed}.`)}
      </p>
    </section>
  );
}
