export type ConsoleStorySortByColorButtonProps = {
  inProgress: boolean;
  error: string | null;
  onSortByColor: () => void;
};

export const ConsoleStorySortByColorButton = ({
  inProgress,
  error,
  onSortByColor,
}: ConsoleStorySortByColorButtonProps) => (
  <>
    <button
      type="button"
      className="console-op-button"
      disabled={inProgress}
      onClick={onSortByColor}
    >
      Sort by color
    </button>
    {error !== null && (
      <span role="alert" className="console-story-reorder-error">
        {error}
      </span>
    )}
  </>
);
