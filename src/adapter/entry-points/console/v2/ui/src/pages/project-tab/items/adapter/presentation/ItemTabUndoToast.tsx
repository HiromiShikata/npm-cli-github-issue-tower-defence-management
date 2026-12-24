export const ItemTabUndoToast = ({
  message,
  remainingSeconds,
  onUndo,
  onDismiss,
}: {
  message: string;
  remainingSeconds: number;
  onUndo: () => void;
  onDismiss: () => void;
}) => (
  <div
    className="console-undo-toast console-undo-toast-blue"
    role="status"
    aria-live="polite"
  >
    <span className="console-undo-toast-message">{message}</span>
    <button type="button" className="console-undo-toast-undo" onClick={onUndo}>
      Undo
    </button>
    <span className="console-undo-toast-countdown" aria-hidden="true">
      {remainingSeconds}s
    </span>
    <button
      type="button"
      className="console-undo-toast-dismiss"
      aria-label="Dismiss"
      onClick={onDismiss}
    >
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
        <path
          fill="currentColor"
          d="m3.3 2.2 4.7 4.7 4.7-4.7 1.1 1.1L9.1 8l4.7 4.7-1.1 1.1L8 9.1l-4.7 4.7-1.1-1.1L6.9 8 2.2 3.3Z"
        />
      </svg>
    </button>
    <span
      className="console-undo-toast-bar"
      style={{
        width: `${Math.max(0, Math.min(100, (remainingSeconds / 5) * 100))}%`,
      }}
      aria-hidden="true"
    />
  </div>
);
