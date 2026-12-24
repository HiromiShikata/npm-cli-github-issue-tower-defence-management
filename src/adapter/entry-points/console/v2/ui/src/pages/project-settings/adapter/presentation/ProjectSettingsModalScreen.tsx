import { useEffect, useState } from 'react';
import type { ConsoleDeviceSettings } from '../../../../adapter/repository/browserConsoleDeviceSettingsStorage';
import { parseConsoleCommentFoldCountInput } from '../../../../domain/ConsoleDeviceSettings';

export type ProjectSettingsModalScreenProps = {
  settings: ConsoleDeviceSettings;
  onSave: (settings: ConsoleDeviceSettings) => void;
  onClose: () => void;
  error: string | null;
};

export const ProjectSettingsModalScreen = ({
  settings,
  onSave,
  onClose,
  error,
}: ProjectSettingsModalScreenProps) => {
  const [draft, setDraft] = useState(settings);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <div
      className="console-settings-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Max settings"
      title="Max settings"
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
        <div className="console-settings-modal-row">
          <span className="console-settings-modal-row-label">
            Show executive summary &amp; action button on Awaiting Owner list
            (all projects)
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={
              draft.awaitingOwnerListVisibility
                .showExecutiveSummaryAndActionButton
            }
            aria-label="Show executive summary & action button on Awaiting Owner list (all projects)"
            className={`console-toggle-switch${draft.awaitingOwnerListVisibility.showExecutiveSummaryAndActionButton ? ' console-toggle-switch--on' : ''}`}
            onClick={() =>
              setDraft((current) => ({
                ...current,
                awaitingOwnerListVisibility: {
                  showExecutiveSummaryAndActionButton:
                    !current.awaitingOwnerListVisibility
                      .showExecutiveSummaryAndActionButton,
                },
              }))
            }
          >
            <span className="console-toggle-switch-thumb" />
          </button>
        </div>
        <div className="console-settings-modal-section">
          <h2 className="console-settings-modal-section-heading">Comments</h2>
          <div className="console-settings-modal-row">
            <label
              htmlFor="console-comment-oldest-count"
              className="console-settings-modal-row-label"
            >
              Oldest
            </label>
            <input
              id="console-comment-oldest-count"
              type="text"
              role="spinbutton"
              inputMode="numeric"
              min={0}
              step={1}
              aria-label="Oldest"
              value={draft.commentFold.oldestCount}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  commentFold: {
                    ...current.commentFold,
                    oldestCount: parseConsoleCommentFoldCountInput(
                      event.target.value,
                    ),
                  },
                }))
              }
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
              type="text"
              role="spinbutton"
              inputMode="numeric"
              min={0}
              step={1}
              aria-label="Latest"
              value={draft.commentFold.latestCount}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  commentFold: {
                    ...current.commentFold,
                    latestCount: parseConsoleCommentFoldCountInput(
                      event.target.value,
                    ),
                  },
                }))
              }
              className="console-settings-modal-input"
            />
          </div>
        </div>
        {error !== null && (
          <p className="console-settings-modal-error" role="alert">
            {error}
          </p>
        )}
        <div className="console-settings-modal-actions">
          <button
            type="button"
            className="console-settings-modal-save"
            onClick={() => onSave(draft)}
            aria-label="Save max settings"
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
};
