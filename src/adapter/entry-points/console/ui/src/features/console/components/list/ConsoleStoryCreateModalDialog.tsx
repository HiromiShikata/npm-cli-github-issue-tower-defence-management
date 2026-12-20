import { useEffect, useRef, useState } from 'react';
import { FIELD_OPTION_COLOR_ORDER } from '../../../../../../../../../domain/entities/FieldOptionColorOrder';
import { CONSOLE_COLOR_PALETTE } from '../../logic/colors';
import type { ConsoleColor } from '../../logic/types';

export type ConsoleStoryCreateModalDialogProps = {
  onSubmit: (storyName: string, color: ConsoleColor) => Promise<void>;
  onClose: () => void;
};

export const ConsoleStoryCreateModalDialog = ({
  onSubmit,
  onClose,
}: ConsoleStoryCreateModalDialogProps) => {
  const [nameInput, setNameInput] = useState('');
  const [selectedColor, setSelectedColor] = useState<ConsoleColor>('RED');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  const handleSubmit = async (): Promise<void> => {
    const trimmed = nameInput.trim();
    if (trimmed.length === 0) {
      setSubmitError('Story name is required');
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onSubmit(trimmed, selectedColor);
      onClose();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="console-modal-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="Add story"
    >
      <button
        type="button"
        className="console-modal-backdrop"
        aria-label="Close dialog"
        onClick={onClose}
      />
      <div className="console-modal-inner">
        <h2 className="console-modal-title">Add story</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmit();
          }}
        >
          <input
            ref={inputRef}
            type="text"
            className="console-modal-input"
            placeholder="Story name"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            disabled={submitting}
          />
          <span className="console-story-color-label">Color</span>
          <div className="console-story-color-palette">
            {FIELD_OPTION_COLOR_ORDER.map((color) => (
              <button
                key={color}
                type="button"
                className="console-story-color-swatch"
                aria-label={color}
                aria-pressed={selectedColor === color}
                style={{ backgroundColor: CONSOLE_COLOR_PALETTE[color].dot }}
                onClick={() => setSelectedColor(color)}
                disabled={submitting}
              >
                {color === 'GRAY' && (
                  <span className="console-story-color-swatch-label">
                    disable
                  </span>
                )}
              </button>
            ))}
          </div>
          {submitError !== null && (
            <p role="alert" className="console-list-error">
              {submitError}
            </p>
          )}
          <div className="console-modal-actions">
            <button
              type="submit"
              className="console-op-button"
              disabled={submitting}
            >
              {submitting ? 'Creating…' : 'Create'}
            </button>
            <button
              type="button"
              className="console-op-button"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
