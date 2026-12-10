export type ConsoleRareActionsProps = {
  onOpenReactivationTrigger: (() => void) | null;
};

export const ConsoleRareActions = ({
  onOpenReactivationTrigger,
}: ConsoleRareActionsProps) => (
    <div className="console-op-group console-op-group-rare-actions">
      <button
        type="button"
        className="console-op-button"
        aria-label="Reactivation Trigger"
        title="Rare actions"
        onClick={onOpenReactivationTrigger ?? undefined}
        disabled={onOpenReactivationTrigger === null}
      >
        ⋯
      </button>
    </div>
  );
