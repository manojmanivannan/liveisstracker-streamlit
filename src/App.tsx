import { useCallback, useRef, useState } from 'react';
import { AboutDialog } from './components/AboutDialog';
import { Hud } from './components/Hud';
import { IssGlobe, type IssGlobeHandle } from './globe/IssGlobe';

export function App() {
  const globeHandleRef = useRef<IssGlobeHandle | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);

  const handleOpenAbout = useCallback(() => setAboutOpen(true), []);
  const handleCloseAbout = useCallback(() => setAboutOpen(false), []);

  return (
    <main className="app-shell">
      <div className="earth-backdrop" aria-hidden="true" />
      <IssGlobe ref={globeHandleRef} />
      <div className="ui-overlay">
        <Hud statusTone="connecting" statusText="Connecting…" onOpenAbout={handleOpenAbout} />
      </div>
      <AboutDialog open={aboutOpen} onClose={handleCloseAbout} />
    </main>
  );
}
