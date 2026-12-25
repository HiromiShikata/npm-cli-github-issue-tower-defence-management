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
      ✕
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
