import { useState } from 'react';
import type { Story } from '../../../../domain/Story';

export type CreateTaskSaveInput = {
  title: string;
  body: string;
  storyName: string;
};

export type CreateTaskSaveResult = { ok: true } | { ok: false; reason: string };

export type CreateTaskDialogProps = {
  stories: Story[];
  onSave: (input: CreateTaskSaveInput) => Promise<CreateTaskSaveResult>;
  onClose: () => void;
};

export const CreateTaskDialog = ({
  stories,
  onSave,
  onClose,
}: CreateTaskDialogProps) => {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [storyName, setStoryName] = useState(stories[0]?.name ?? '');
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const result = await onSave({ title, body, storyName });
    if (result.ok) onClose();
    else setError(result.reason);
  };

  return (
    <div
      role="dialog"
      aria-label="Create new task"
      className="fixed right-2 top-14 z-10 rounded border border-[#30363d] bg-[#161b22] p-4 shadow-lg"
    >
      <h2 className="mb-3 text-base">Create new task</h2>
      <label className="mb-3 flex flex-col gap-1">
        Task title
        <input
          aria-label="Task title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      <label className="mb-3 flex flex-col gap-1">
        Task body
        <textarea
          aria-label="Task body"
          value={body}
          onChange={(event) => setBody(event.target.value)}
        />
      </label>
      <label className="mb-3 flex flex-col gap-1">
        Story
        <select
          aria-label="Story"
          value={storyName}
          onChange={(event) => setStoryName(event.target.value)}
        >
          {stories.map((story) => (
            <option key={story.storyOptionId} value={story.name}>
              {story.name}
            </option>
          ))}
        </select>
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
