export type ConsoleStorySortByColorButtonProps = {
  inProgress: boolean;
  saving?: boolean;
  error: string | null;
  onSortByColor: () => void;
};

export const ConsoleStorySortByColorButton = ({
  inProgress,
  saving = false,
  error,
  onSortByColor,
}: ConsoleStorySortByColorButtonProps) => (
  <>
    <button
      type="button"
      className="console-op-button"
      aria-label="Sort by color"
      disabled={inProgress}
      onClick={onSortByColor}
    >
      <span className="console-story-sort-by-color-label">
        <span
          className={
            saving ? 'console-story-sort-by-color-label--hidden' : undefined
          }
        >
          Sort by color
        </span>
        {saving && <span role="status">Saving…</span>}
      </span>
    </button>
    {error !== null && (
      <span role="alert" className="console-story-reorder-error">
        {error}
      </span>
    )}
  </>
);
