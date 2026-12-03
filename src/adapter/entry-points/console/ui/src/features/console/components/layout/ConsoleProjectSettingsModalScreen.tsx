import { ConsoleToggleSwitch } from '../shared/ConsoleToggleSwitch';

export type ConsoleProjectSettingsModalScreenProps = {
  pjcodes: string[];
  inputValues: Record<string, string>;
  onChangeInput: (pjcode: string, value: string) => void;
  isLoading: boolean;
  isSaving: boolean;
  error: string | null;
  nameWithOwnerByPjcode?: Record<string, string> | null;
  showExecutiveSummaryAndActionButtonOnAwaitingOwnerList: boolean;
  onChangeShowExecutiveSummaryAndActionButtonOnAwaitingOwnerList: (
    enabled: boolean,
  ) => void;
  commentOldestCount: number;
  commentLatestCount: number;
  onChangeCommentOldestCount: (count: number) => void;
  onChangeCommentLatestCount: (count: number) => void;
  onSave: () => void;
  onClose: () => void;
};

export const ConsoleProjectSettingsModalScreen = ({
  pjcodes,
  inputValues,
  onChangeInput,
  isLoading,
  isSaving,
  error,
  nameWithOwnerByPjcode = null,
  showExecutiveSummaryAndActionButtonOnAwaitingOwnerList,
  onChangeShowExecutiveSummaryAndActionButtonOnAwaitingOwnerList,
  commentOldestCount,
  commentLatestCount,
  onChangeCommentOldestCount,
  onChangeCommentLatestCount,
  onSave,
  onClose,
}: ConsoleProjectSettingsModalScreenProps) => {
  const hasInvalidProjectValue = pjcodes.some((pjcode) => {
    const v = inputValues[pjcode] ?? '';
    if (v === '') {
      return false;
    }
    const parsed = parseInt(v, 10);
    return Number.isNaN(parsed) || parsed < 0 || parsed > 999;
  });
  const isSaveDisabled = isSaving || hasInvalidProjectValue;

  return (
    <div
      className="console-settings-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Max settings"
    >
      <div className="console-settings-modal-bar">
        <span className="console-settings-modal-title">Max settings</span>
        <button
          type="button"
          className="console-settings-modal-close"
          aria-label="Close max settings"
          onClick={onClose}
        >
          ✕
        </button>
      </div>
      <div className="console-settings-modal-body">
        {isLoading ? (
          <p className="console-settings-modal-loading">Loading…</p>
        ) : (
          <ul className="console-settings-modal-project-list">
            {pjcodes.map((pjcode) => {
              const nameWithOwner = nameWithOwnerByPjcode?.[pjcode] ?? null;
              return (
                <li key={pjcode} className="console-settings-modal-project-row">
                  <label
                    htmlFor={`max-preparing-count-${pjcode}`}
                    className="console-settings-modal-label"
                  >
                    {pjcode}
                  </label>
                  <input
                    id={`max-preparing-count-${pjcode}`}
                    type="number"
                    min={0}
                    max={999}
                    step={1}
                    className="console-settings-modal-input"
                    value={inputValues[pjcode] ?? ''}
                    onChange={(e) => onChangeInput(pjcode, e.target.value)}
                    disabled={isSaving}
                    aria-label={`Maximum preparing issues count for ${pjcode}`}
                  />
                  {nameWithOwner !== null && (
                    <a
                      href={`https://github.com/${nameWithOwner}/issues/new`}
                      target="_blank"
                      rel="noreferrer"
                      className="console-settings-modal-create-link"
                      aria-label={`Create task in ${pjcode}`}
                    >
                      +
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {!isLoading && (
          <div className="console-settings-modal-row">
            <span className="console-settings-modal-row-label">
              Show executive summary & action button on Awaiting Owner list (all
              projects)
            </span>
            <ConsoleToggleSwitch
              checked={showExecutiveSummaryAndActionButtonOnAwaitingOwnerList}
              ariaLabel="Show executive summary & action button on Awaiting Owner list (all projects)"
              onChange={
                onChangeShowExecutiveSummaryAndActionButtonOnAwaitingOwnerList
              }
              disabled={isSaving}
            />
          </div>
        )}
        {!isLoading && (
          <div className="console-settings-modal-section">
            <span className="console-settings-modal-section-heading">
              Comments
            </span>
            <div className="console-settings-modal-row">
              <label
                htmlFor="console-comment-oldest-count"
                className="console-settings-modal-row-label"
              >
                Oldest
              </label>
              <input
                id="console-comment-oldest-count"
                type="number"
                min={0}
                step={1}
                aria-label="Oldest"
                value={commentOldestCount}
                onChange={(e) =>
                  onChangeCommentOldestCount(
                    Math.max(0, parseInt(e.target.value, 10) || 0),
                  )
                }
                disabled={isSaving}
                className="console-settings-modal-input"
              />
            </div>
            <div className="console-settings-modal-row">
              <label
                htmlFor="console-comment-latest-count"
                className="console-settings-modal-row-label"
              >
                Latest
              </label>
              <input
                id="console-comment-latest-count"
                type="number"
                min={0}
                step={1}
                aria-label="Latest"
                value={commentLatestCount}
                onChange={(e) =>
                  onChangeCommentLatestCount(
                    Math.max(0, parseInt(e.target.value, 10) || 0),
                  )
                }
                disabled={isSaving}
                className="console-settings-modal-input"
              />
            </div>
          </div>
        )}
        {error !== null && (
          <p className="console-settings-modal-error" role="alert">
            {error}
          </p>
        )}
        {!isLoading && (
          <div className="console-settings-modal-actions">
            <button
              type="button"
              className="console-settings-modal-save"
              onClick={onSave}
              disabled={isSaveDisabled}
              aria-label="Save max settings"
            >
              {isSaving ? 'Saving…' : 'Save'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
