import { useRef, useState } from 'react';

export type ProjectItemMarkdownEditorProps = {
  body: string;
  onSave: (body: string) => void;
  onCancel: () => void;
};

export const ProjectItemMarkdownEditor = ({
  body,
  onSave,
  onCancel,
}: ProjectItemMarkdownEditorProps) => {
  const [value, setValue] = useState(body);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const save = () => {
    const currentValue = textareaRef.current?.value ?? value;
    if (currentValue.trim() === '' || currentValue === body) onCancel();
    else onSave(currentValue);
  };
  return (
    <div className="console-markdown-editor">
      <textarea
        aria-label="Edit markdown"
        ref={textareaRef}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel();
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            save();
          }
        }}
        value={value}
      />
      <button onClick={save} type="button">
        Save
      </button>
      <button onClick={onCancel} type="button">
        Cancel
      </button>
    </div>
  );
};
