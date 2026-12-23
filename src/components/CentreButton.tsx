export interface CentreButtonProps {
  onClick: () => void;
  disabled?: boolean;
}

export function CentreButton({ onClick, disabled = false }: CentreButtonProps) {
  return (
    <button
      type="button"
      className="centre-button"
      onClick={onClick}
      disabled={disabled}
      aria-label="Centre on ISS"
      title="Centre camera on the International Space Station"
    >
      <svg
        className="centre-button-icon"
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <circle cx="12" cy="12" r="6" />
        <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
        <line x1="12" y1="2" x2="12" y2="5" />
        <line x1="12" y1="19" x2="12" y2="22" />
        <line x1="2" y1="12" x2="5" y2="12" />
        <line x1="19" y1="12" x2="22" y2="12" />
      </svg>
      <span>Centre on ISS</span>
    </button>
  );
}
