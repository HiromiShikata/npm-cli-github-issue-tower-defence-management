import { useEffect, useState } from 'react';
import type { ConsoleDeviceSettings } from '../../../../adapter/repository/browserConsoleDeviceSettingsStorage';
import { parseConsoleCommentFoldCountInput } from '../../../../domain/ConsoleDeviceSettings';
import type { ProjectPreparationLimit } from '../../../../domain/ProjectPreparationLimit';
import { parseProjectPreparationLimitInput } from '../../../../domain/ProjectPreparationLimit';

export type ProjectSettingsModalScreenProps = {
  settings: ConsoleDeviceSettings;
  projects: ProjectPreparationLimit[];
  isLoadingProjects: boolean;
  isSaving: boolean;
  isClosing: boolean;
  onSave: (
    settings: ConsoleDeviceSettings,
    projectInputs: Record<string, string>,
  ) => Promise<void>;
  onClose: () => void;
  error: string | null;
};

const initialProjectInputs = (
  projects: ProjectPreparationLimit[],
): Record<string, string> =>
  Object.fromEntries(
    projects.map((project) => [
      project.pjcode,
      project.maximumPreparingIssuesCount?.toString() ?? '',
    ]),
  );

export const ProjectSettingsModalScreen = ({
  settings,
  projects,
  isLoadingProjects,
  isSaving,
  isClosing,
  onSave,
  onClose,
  error,
}: ProjectSettingsModalScreenProps) => {
  const [draftSettings, setDraftSettings] = useState(settings);
  const [projectInputs, setProjectInputs] = useState(() =>
    initialProjectInputs(projects),
  );

  useEffect(() => setDraftSettings(settings), [settings]);
  useEffect(() => {
    setProjectInputs((current) => {
      const next = initialProjectInputs(projects);
      for (const project of projects) {
        if (project.pjcode in current)
          next[project.pjcode] = current[project.pjcode];
      }
      return next;
    });
  }, [projects]);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const hasInvalidProjectValue = projects.some(
    (project) =>
      parseProjectPreparationLimitInput(projectInputs[project.pjcode] ?? '')
        .kind === 'invalid',
  );

  if (isClosing) return null;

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
        {isLoadingProjects ? (
          <p className="console-settings-modal-loading">Loading…</p>
        ) : (
          <ul className="console-settings-modal-project-list">
            {projects.map((project) => {
              const inputValue = projectInputs[project.pjcode] ?? '';
              return (
                <li
                  key={project.pjcode}
                  className="console-settings-modal-project-row"
                >
                  <label
                    htmlFor={`max-preparing-count-${project.pjcode}`}
                    className="console-settings-modal-label"
                  >
                    {project.pjcode}
                  </label>
                  <input
                    id={`max-preparing-count-${project.pjcode}`}
                    type="number"
                    min={0}
                    max={999}
                    step={1}
                    className="console-settings-modal-input"
                    value={inputValue}
                    onChange={(event) =>
                      setProjectInputs((current) => ({
                        ...current,
                        [project.pjcode]: event.target.value,
                      }))
                    }
                    disabled={isSaving}
                    aria-label={`Maximum preparing issues count for ${project.pjcode}`}
                    aria-invalid={
                      parseProjectPreparationLimitInput(inputValue).kind ===
                      'invalid'
                    }
                  />
                  {project.repositoryNameWithOwner !== undefined && (
                    <a
                      href={`https://github.com/${project.repositoryNameWithOwner}/issues/new`}
                      target="_blank"
                      rel="noreferrer"
                      className="console-settings-modal-create-link"
                      aria-label={`Create task in ${project.pjcode}`}
                    >
                      +
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <div className="console-settings-modal-row">
          <span className="console-settings-modal-row-label">
            Show executive summary &amp; action button on Awaiting Owner list
            (all projects)
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={
              draftSettings.awaitingOwnerListVisibility
                .showExecutiveSummaryAndActionButton
            }
            aria-label="Show executive summary & action button on Awaiting Owner list (all projects)"
            className={`console-toggle-switch${draftSettings.awaitingOwnerListVisibility.showExecutiveSummaryAndActionButton ? ' console-toggle-switch--on' : ''}`}
            onClick={() =>
              setDraftSettings((current) => ({
                ...current,
                awaitingOwnerListVisibility: {
                  showExecutiveSummaryAndActionButton:
                    !current.awaitingOwnerListVisibility
                      .showExecutiveSummaryAndActionButton,
                },
              }))
            }
            disabled={isSaving}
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
              value={draftSettings.commentFold.oldestCount}
              onChange={(event) =>
                setDraftSettings((current) => ({
                  ...current,
                  commentFold: {
                    ...current.commentFold,
                    oldestCount: parseConsoleCommentFoldCountInput(
                      event.target.value,
                    ),
                  },
                }))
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
              type="text"
              role="spinbutton"
              inputMode="numeric"
              min={0}
              step={1}
              aria-label="Latest"
              value={draftSettings.commentFold.latestCount}
              onChange={(event) =>
                setDraftSettings((current) => ({
                  ...current,
                  commentFold: {
                    ...current.commentFold,
                    latestCount: parseConsoleCommentFoldCountInput(
                      event.target.value,
                    ),
                  },
                }))
              }
              disabled={isSaving}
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
            onClick={() => void onSave(draftSettings, projectInputs)}
            disabled={isSaving || hasInvalidProjectValue}
            aria-label="Save max settings"
          >
            {isSaving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
};
