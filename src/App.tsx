import { useCallback, useMemo, useRef, useState } from 'react';
import { AboutDialog } from './components/AboutDialog';
import { CentreButton } from './components/CentreButton';
import { CitySearch } from './components/CitySearch';
import { Hud } from './components/Hud';
import { PassPanel } from './components/PassPanel';
import {
  IssGlobe,
  type GlobeArc,
  type GroundTrackPath,
  type HomePin,
  type IssGlobeHandle,
} from './globe/IssGlobe';
import { usePrefersReducedMotion } from './lib/reducedMotion';
import type { HomeCity } from './live/types';
import { useLiveIss } from './live/useLiveIss';

export function App() {
  const globeHandleRef = useRef<IssGlobeHandle | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const reducedMotion = usePrefersReducedMotion();

  const { tle, home, setHome, groundTrack, subSolar, telemetry, getSampleAt } = useLiveIss({
    reducedMotion,
  });

  const groundTracks = useMemo<ReadonlyArray<GroundTrackPath>>(
    () => (groundTrack.length > 0 ? [{ points: groundTrack }] : []),
    [groundTrack],
  );

  const homePin = useMemo<HomePin | null>(
    () => (home ? { name: home.name, lat: home.lat, lng: home.lon } : null),
    [home],
  );

  // Home<->ISS arc recomputed at 1 Hz from the telemetry tick (never per frame).
  const arcs = useMemo<ReadonlyArray<GlobeArc>>(() => {
    if (
      !home ||
      telemetry.latitude === null ||
      telemetry.longitude === null ||
      telemetry.distanceKm === null
    ) {
      return [];
    }
    return [
      {
        startLat: home.lat,
        startLng: home.lon,
        endLat: telemetry.latitude,
        endLng: telemetry.longitude,
      },
    ];
  }, [home, telemetry.latitude, telemetry.longitude, telemetry.distanceKm]);

  const handleOpenAbout = useCallback(() => setAboutOpen(true), []);
  const handleCloseAbout = useCallback(() => setAboutOpen(false), []);
  const handleSelectHome = useCallback((city: HomeCity) => setHome(city), [setHome]);
  const handleClearHome = useCallback(() => setHome(null), [setHome]);

  const handleCentreOnIss = useCallback(() => {
    const sample = getSampleAt(Date.now() / 1000);
    if (!sample) return;
    globeHandleRef.current?.centreOnIss({ lat: sample.lat, lng: sample.lon }, reducedMotion);
  }, [getSampleAt, reducedMotion]);

  return (
    <main className="app-shell">
      <div className="earth-backdrop" aria-hidden="true" />
      <IssGlobe
        ref={globeHandleRef}
        subSolar={subSolar}
        groundTracks={groundTracks}
        homeCity={homePin}
        arcs={arcs}
        sampleIssPosition={getSampleAt}
        issDesaturated={telemetry.issDesaturated}
        reducedMotion={reducedMotion}
      />
      <div className="ui-overlay">
        <Hud
          latitude={telemetry.latitude}
          longitude={telemetry.longitude}
          altitudeKm={telemetry.altitudeKm}
          orbitalSpeedKmh={telemetry.orbitalSpeedKmh}
          distanceKm={telemetry.distanceKm}
          homeCityName={home?.name ?? null}
          statusTone={telemetry.status}
          statusText={telemetry.statusText}
          statusDetail={telemetry.statusDetail}
          liveSummary={telemetry.liveSummary}
          onOpenAbout={handleOpenAbout}
        >
          <CitySearch
            homeCity={home}
            onSelectHome={handleSelectHome}
            onClearHome={handleClearHome}
          />
        </Hud>
        <CentreButton onClick={handleCentreOnIss} />
        <PassPanel tle={tle} home={home} />
      </div>
      <AboutDialog open={aboutOpen} onClose={handleCloseAbout} />
    </main>
  );
}
