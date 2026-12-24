type ConsoleStorySearchInputProps = {
  value: string;
  onChange: (query: string) => void;
};

export const ConsoleStorySearchInput = ({
  value,
  onChange,
}: ConsoleStorySearchInputProps) => (
  <div className="console-story-search-input">
    <input
      type="search"
      aria-label="ストーリーとタスクを検索"
      data-testid="console-story-search-input"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
    {value !== '' && (
      <button
        type="button"
        aria-label="検索をクリア"
        data-testid="console-story-search-clear"
        onClick={() => onChange('')}
      >
        ×
      </button>
    )}
  </div>
);
