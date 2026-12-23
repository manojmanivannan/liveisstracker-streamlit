import { useCallback, useMemo, useRef, useState } from 'react';
import { AboutDialog } from './components/AboutDialog';
import { Hud } from './components/Hud';
import { IssGlobe, type GroundTrackPath, type IssGlobeHandle } from './globe/IssGlobe';
import { useLiveIss } from './live/useLiveIss';

export function App() {
  const globeHandleRef = useRef<IssGlobeHandle | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);

  const { groundTrack, subSolar, telemetry, getSampleAt } = useLiveIss();

  const groundTracks = useMemo<ReadonlyArray<GroundTrackPath>>(
    () => (groundTrack.length > 0 ? [{ points: groundTrack }] : []),
    [groundTrack],
  );

  const handleOpenAbout = useCallback(() => setAboutOpen(true), []);
  const handleCloseAbout = useCallback(() => setAboutOpen(false), []);

  return (
    <main className="app-shell">
      <div className="earth-backdrop" aria-hidden="true" />
      <IssGlobe
        ref={globeHandleRef}
        subSolar={subSolar}
        groundTracks={groundTracks}
        sampleIssPosition={getSampleAt}
        issDesaturated={telemetry.issDesaturated}
      />
      <div className="ui-overlay">
        <Hud
          latitude={telemetry.latitude}
          longitude={telemetry.longitude}
          altitudeKm={telemetry.altitudeKm}
          orbitalSpeedKmh={telemetry.orbitalSpeedKmh}
          distanceKm={null}
          statusTone={telemetry.status}
          statusText={telemetry.statusText}
          statusDetail={telemetry.statusDetail}
          liveSummary={telemetry.liveSummary}
          onOpenAbout={handleOpenAbout}
        />
      </div>
      <AboutDialog open={aboutOpen} onClose={handleCloseAbout} />
    </main>
  );
}
