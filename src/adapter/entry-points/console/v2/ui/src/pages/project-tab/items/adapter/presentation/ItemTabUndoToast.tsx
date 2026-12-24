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
  <div role="status">
    <span>
      {message} ({remainingSeconds})
    </span>
    <button type="button" onClick={onUndo}>
      Undo
    </button>
    <button type="button" aria-label="Dismiss" onClick={onDismiss}>
      ×
    </button>
  </div>
);
