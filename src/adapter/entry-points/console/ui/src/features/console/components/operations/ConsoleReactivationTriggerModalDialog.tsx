import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  formatDependedIssueUrlsText,
  formatNextActionHourLabel,
  isReactivationTriggerChanged,
  parseDependedIssueUrlsText,
  type ReactivationTriggerValue,
} from '../../logic/consoleReactivationTrigger';

const NEXT_ACTION_HOURS = Array.from({ length: 24 }, (_, hour) => hour);

export type ConsoleReactivationTriggerModalDialogProps = {
  isOpen: boolean;
  current: ReactivationTriggerValue;
  onSave: (draft: ReactivationTriggerValue) => void;
  onCancel: () => void;
  saveErrorMessage?: string | null;
  isSaving?: boolean;
};

export const ConsoleReactivationTriggerModalDialog = ({
  isOpen,
  current,
  onSave,
  onCancel,
  saveErrorMessage = null,
  isSaving = false,
}: ConsoleReactivationTriggerModalDialogProps) => {
  const [dependedIssueUrlsText, setDependedIssueUrlsText] = useState('');
  const [nextActionDate, setNextActionDate] = useState('');
  const [nextActionHour, setNextActionHour] = useState('');
  const wasOpen = useRef(false);

  useEffect(() => {
    if (isOpen && !wasOpen.current) {
      setDependedIssueUrlsText(
        formatDependedIssueUrlsText(current.dependedIssueUrls),
      );
      setNextActionDate(current.nextActionDate ?? '');
      setNextActionHour(
        current.nextActionHour === null ? '' : String(current.nextActionHour),
      );
    }
    wasOpen.current = isOpen;
  }, [current, isOpen]);

  if (!isOpen) {
    return null;
  }

  const draft: ReactivationTriggerValue = {
    dependedIssueUrls: parseDependedIssueUrlsText(dependedIssueUrlsText),
    nextActionDate: nextActionDate === '' ? null : nextActionDate,
    nextActionHour: nextActionHour === '' ? null : Number(nextActionHour),
  };

  return createPortal(
    <div
      className="console-reactivation-trigger-overlay"
      data-testid="reactivation-trigger-overlay"
    >
      <div
        className="console-reactivation-trigger-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Reactivation Trigger"
      >
        <h2 className="console-reactivation-trigger-title console-timer-settings-title">
          Reactivation Trigger
        </h2>
        <label className="console-reactivation-trigger-label">
          Depended Issue URL
          <textarea
            value={dependedIssueUrlsText}
            onChange={(event) => setDependedIssueUrlsText(event.target.value)}
            disabled={isSaving}
          />
        </label>
        <div className="console-reactivation-trigger-field">
          <label htmlFor="reactivation-trigger-date">Next Action Date</label>
          <div className="console-reactivation-trigger-input-row">
            <input
              id="reactivation-trigger-date"
              type="date"
              value={nextActionDate}
              onChange={(event) => setNextActionDate(event.target.value)}
              disabled={isSaving}
            />
            <button
              type="button"
              aria-label="Clear next action date"
              className="console-reactivation-trigger-clear"
              onClick={() => setNextActionDate('')}
              disabled={isSaving || nextActionDate === ''}
            >
              ✕
            </button>
          </div>
        </div>
        <div className="console-reactivation-trigger-field">
          <label htmlFor="reactivation-trigger-hour">
            Next Action Hour (UTC)
          </label>
          <div className="console-reactivation-trigger-input-row">
            <select
              id="reactivation-trigger-hour"
              value={nextActionHour}
              onChange={(event) => setNextActionHour(event.target.value)}
              disabled={isSaving}
            >
              <option value="">Select an hour</option>
              {NEXT_ACTION_HOURS.map((hour) => (
                <option key={`hour-${hour}`} value={hour}>
                  {formatNextActionHourLabel(hour)}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label="Clear next action hour"
              className="console-reactivation-trigger-clear"
              onClick={() => setNextActionHour('')}
              disabled={isSaving || nextActionHour === ''}
            >
              ✕
            </button>
          </div>
        </div>
        {saveErrorMessage !== null && (
          <p className="console-reactivation-trigger-error" role="alert">
            {saveErrorMessage}
          </p>
        )}
        <div className="console-reactivation-trigger-actions">
          <button
            type="button"
            className="console-op-button"
            onClick={onCancel}
            disabled={isSaving}
          >
            Cancel
          </button>
          <button
            type="button"
            className="console-op-button"
            onClick={() => onSave(draft)}
            disabled={isSaving || !isReactivationTriggerChanged(current, draft)}
          >
            Save
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
