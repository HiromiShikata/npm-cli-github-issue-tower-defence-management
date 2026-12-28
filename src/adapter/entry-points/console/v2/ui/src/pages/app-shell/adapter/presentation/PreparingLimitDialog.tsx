import { useState } from 'react';

export type PreparingLimitSaveResult =
  { ok: true } | { ok: false; reason: string };

export type PreparingLimitDialogProps = {
  pjcode: string;
  initialValue: number | null;
  onSave: (raw: string) => Promise<PreparingLimitSaveResult>;
  onClose: () => void;
};

export const PreparingLimitDialog = ({
  pjcode,
  initialValue,
  onSave,
  onClose,
}: PreparingLimitDialogProps) => {
  const [rawValue, setRawValue] = useState(
    initialValue === null ? '' : String(initialValue),
  );
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const result = await onSave(rawValue);
    if (result.ok) onClose();
    else setError(result.reason);
  };

  return (
    <div
      role="dialog"
      aria-label="Max settings"
      className="fixed right-2 top-14 z-10 rounded border border-[#30363d] bg-[#161b22] p-4 shadow-lg"
    >
      <h2 className="mb-3 text-base">Max settings</h2>
      <label className="mb-3 flex flex-col gap-1">
        Maximum preparing issues count for {pjcode}
        <input
          type="number"
          aria-label={`Maximum preparing issues count for ${pjcode}`}
          value={rawValue}
          onChange={(event) => setRawValue(event.target.value)}
        />
      </label>
      {error !== null && <div role="alert">{error}</div>}
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" onClick={() => void save()}>
          Save
        </button>
      </div>
    </div>
  );
};
