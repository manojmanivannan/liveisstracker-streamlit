import { useEffect, useRef, type MouseEvent } from 'react';

export interface AboutDialogProps {
  open: boolean;
  onClose: () => void;
}

export function AboutDialog({ open, onClose }: AboutDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const handleBackdropClick = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target === dialogRef.current) {
      onClose();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="about-dialog"
      aria-labelledby="about-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
      onClick={handleBackdropClick}
    >
      <div className="about-dialog-content">
        <header className="about-dialog-header">
          <h2 id="about-dialog-title" className="about-dialog-title">
            About ISS Live Tracker
          </h2>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Close about dialog"
          >
            ✕
          </button>
        </header>

        <p className="about-dialog-intro">
          A keyless, static browser tracker for the International Space Station with local SGP4
          orbit propagation and visible pass predictions.
        </p>

        <section className="about-credits" aria-label="Data sources and credits">
          <h3 className="about-section-heading">Data sources &amp; credits</h3>
          <ul className="about-credit-list">
            <li>
              <strong>NASA Earth Observatory</strong> — Blue Marble Earth imagery (public domain,
              self-hosted at 2048×1024).
            </li>
            <li>
              <strong>CelesTrak</strong> — NORAD Two-Line Element (TLE) orbital elements used for
              local SGP4 propagation and pass prediction.
            </li>
            <li>
              <strong>wheretheiss.at</strong> — Live ISS position fixes, altitude, and orbital
              speed feed.
            </li>
            <li>
              <strong>OpenStreetMap Nominatim</strong> — Keyless home city search geocoding.
            </li>
          </ul>
        </section>

        <footer className="about-dialog-footer">
          <button type="button" className="primary-button" onClick={onClose}>
            Close
          </button>
        </footer>
      </div>
    </dialog>
  );
}
