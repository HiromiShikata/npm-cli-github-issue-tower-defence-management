import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useConsoleNow } from '../../hooks/useConsoleNow';
import {
  buildConsoleTimerHeaderView,
  type ConsoleTimerHeaderView,
  type ConsoleTimerHeaderViewBuildInput,
} from '../../logic/consoleTimerHeader';
import { DEFAULT_TIMER_MINUTES } from '../../logic/timerSettings';
import { ConsoleToggleSwitch } from '../shared/ConsoleToggleSwitch';

export type ConsoleTimerSettingsModalDialogProps = {
  isOpen: boolean;
  isTimerActive: boolean;
  timerMode: boolean;
  projectMinutes: Record<string, number>;
  pjcodes: string[];
  isLoadingPjcodes: boolean;
  projectListError?: Error | null;
  saveError?: string | null;
  onRetryProjects?: () => void;
  onOpen: () => void;
  onToggleTimerMode: (enabled: boolean) => void;
  onChangeMinutes: (pjcode: string, minutes: number) => void;
  onSave: () => void;
  onClose: () => void;
  timerHeaderView?: ConsoleTimerHeaderView | null;
  timerHeaderInput?: ConsoleTimerHeaderViewBuildInput;
};

const ConsoleTimerSettingsModalDialogContent = ({
  isOpen,
  isTimerActive,
  timerMode,
  projectMinutes,
  pjcodes,
  isLoadingPjcodes,
  projectListError = null,
  saveError = null,
  onRetryProjects,
  onOpen,
  onToggleTimerMode,
  onChangeMinutes,
  onSave,
  onClose,
  liveTimerHeaderView,
}: ConsoleTimerSettingsModalDialogProps & {
  liveTimerHeaderView?: ConsoleTimerHeaderView | null;
}) => {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [dialogPos, setDialogPos] = useState<{
    top: number;
    right: number;
  } | null>(null);

  useEffect(() => {
    if (isOpen && buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect();
      const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
      const rawRight = viewportWidth - rect.right;
      const dialogMinWidth = 280;
      const margin = 8;
      setDialogPos({
        top: rect.bottom + 4,
        right: Math.max(
          margin,
          Math.min(rawRight, viewportWidth - dialogMinWidth - margin),
        ),
      });
    }
  }, [isOpen]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`console-timer-settings-button${isTimerActive ? ' console-timer-settings-button--active' : ''}`}
        {...(liveTimerHeaderView !== null && liveTimerHeaderView !== undefined
          ? { 'data-tone': liveTimerHeaderView.tone }
          : {})}
        aria-label="Timer"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onClick={onOpen}
      >
        {liveTimerHeaderView === null || liveTimerHeaderView === undefined ? (
          '⏱'
        ) : (
          <span className="console-timer-settings-button-pill">
            <span>⏱</span>
            <span className="console-timer-settings-button-time">
              {liveTimerHeaderView.timeText}
            </span>
            <span className="console-timer-settings-button-arrow">→</span>
            <span className="console-timer-settings-button-next">
              {liveTimerHeaderView.nextText}
            </span>
          </span>
        )}
      </button>
      {saveError !== null && (
        <div className="console-timer-settings-error" role="alert">
          <p className="console-timer-settings-error-message">{saveError}</p>
        </div>
      )}
      {isOpen &&
        createPortal(
          <div className="console-timer-settings-overlay">
            <button
              type="button"
              className="console-timer-settings-backdrop"
              aria-label="Close settings"
              onClick={onClose}
            />
            <div
              className="console-timer-settings-dialog-inner"
              role="dialog"
              aria-modal="true"
              aria-label="Timer"
              style={
                dialogPos !== null
                  ? {
                      position: 'fixed',
                      top: dialogPos.top,
                      right: dialogPos.right,
                    }
                  : undefined
              }
            >
              <h2 className="console-timer-settings-title">Timer</h2>
              {isLoadingPjcodes && pjcodes.length === 0 ? (
                <div className="console-timer-settings-loading">
                  Loading projects...
                </div>
              ) : projectListError !== null && pjcodes.length === 0 ? (
                <div className="console-timer-settings-error" role="alert">
                  <p className="console-timer-settings-error-message">
                    Failed to load projects. Retrying automatically.
                  </p>
                  <button
                    type="button"
                    className="console-timer-settings-retry"
                    onClick={onRetryProjects}
                    disabled={onRetryProjects === undefined}
                  >
                    Retry
                  </button>
                </div>
              ) : (
                <table className="console-timer-settings-project-table">
                  <thead>
                    <tr>
                      <th className="console-timer-settings-th">Project</th>
                      <th className="console-timer-settings-th console-timer-settings-th-minutes">
                        Min
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {pjcodes.map((pjcode) => (
                      <tr
                        key={pjcode}
                        className="console-timer-settings-project-row"
                      >
                        <td>
                          <label
                            htmlFor={`timer-minutes-${pjcode}`}
                            className="console-timer-settings-pjcode"
                          >
                            {pjcode}
                          </label>
                        </td>
                        <td className="console-timer-settings-minutes-cell">
                          <div className="console-timer-settings-minutes-stepper">
                            <button
                              type="button"
                              className="console-timer-settings-minutes-step-btn"
                              aria-label={`Decrease minutes for ${pjcode}`}
                              onClick={() =>
                                onChangeMinutes(
                                  pjcode,
                                  Math.max(
                                    0,
                                    (projectMinutes[pjcode] ??
                                      DEFAULT_TIMER_MINUTES) - 1,
                                  ),
                                )
                              }
                            >
                              −
                            </button>
                            <input
                              id={`timer-minutes-${pjcode}`}
                              type="number"
                              min={0}
                              max={999}
                              value={
                                (projectMinutes[pjcode] ??
                                  DEFAULT_TIMER_MINUTES) === 0
                                  ? ''
                                  : (projectMinutes[pjcode] ??
                                    DEFAULT_TIMER_MINUTES)
                              }
                              onChange={(e) =>
                                onChangeMinutes(
                                  pjcode,
                                  (() => {
                                    const minutes = Number(e.target.value);
                                    return Number.isFinite(minutes) &&
                                      Number.isInteger(minutes) &&
                                      minutes >= 0
                                      ? minutes
                                      : 0;
                                  })(),
                                )
                              }
                              className="console-timer-settings-minutes-input"
                            />
                            <button
                              type="button"
                              className="console-timer-settings-minutes-step-btn"
                              aria-label={`Increase minutes for ${pjcode}`}
                              onClick={() =>
                                onChangeMinutes(
                                  pjcode,
                                  Math.min(
                                    999,
                                    (projectMinutes[pjcode] ??
                                      DEFAULT_TIMER_MINUTES) + 1,
                                  ),
                                )
                              }
                            >
                              +
                            </button>
                          </div>
                          <span className="console-timer-settings-minutes-label">
                            {(projectMinutes[pjcode] ??
                              DEFAULT_TIMER_MINUTES) === 0
                              ? 'Skip'
                              : 'min'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div className="console-timer-settings-row">
                <span className="console-timer-settings-label">Timer Mode</span>
                <ConsoleToggleSwitch
                  checked={timerMode}
                  ariaLabel="Timer Mode"
                  onChange={onToggleTimerMode}
                />
              </div>
              <div className="console-timer-settings-actions">
                <button
                  type="button"
                  className="console-timer-settings-save"
                  onClick={onSave}
                >
                  Save and Close
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};

const ConsoleTimerSettingsModalDialogWithInput = ({
  timerHeaderInput,
  ...props
}: ConsoleTimerSettingsModalDialogProps & {
  timerHeaderInput: ConsoleTimerHeaderViewBuildInput;
}) => {
  if (timerHeaderInput.nowMs !== undefined) {
    return (
      <ConsoleTimerSettingsModalDialogContent
        {...props}
        liveTimerHeaderView={buildConsoleTimerHeaderView(timerHeaderInput)}
      />
    );
  }
  return (
    <ConsoleTimerSettingsModalDialogLive
      {...props}
      timerHeaderInput={timerHeaderInput}
    />
  );
};

const ConsoleTimerSettingsModalDialogLive = ({
  timerHeaderInput,
  ...props
}: ConsoleTimerSettingsModalDialogProps & {
  timerHeaderInput: ConsoleTimerHeaderViewBuildInput;
}) => {
  const clockNow = useConsoleNow();
  return (
    <ConsoleTimerSettingsModalDialogContent
      {...props}
      liveTimerHeaderView={buildConsoleTimerHeaderView({
        ...timerHeaderInput,
        nowMs: clockNow,
      })}
    />
  );
};

export const ConsoleTimerSettingsModalDialog = (
  props: ConsoleTimerSettingsModalDialogProps,
) =>
  props.timerHeaderInput === undefined ? (
    <ConsoleTimerSettingsModalDialogContent
      {...props}
      liveTimerHeaderView={props.timerHeaderView}
    />
  ) : (
    <ConsoleTimerSettingsModalDialogWithInput
      {...props}
      timerHeaderInput={props.timerHeaderInput}
    />
  );
