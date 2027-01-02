import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

export type ProjectItemTitleEditorProps = {
  title: string;
  onRename: (newTitle: string) => unknown;
};

export const ProjectItemTitleEditor = ({
  title,
  onRename,
}: ProjectItemTitleEditorProps) => {
  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState(title);
  const [displayTitle, setDisplayTitle] = useState(title);
  const inputRef = useRef<HTMLInputElement>(null);
  const renameRequestIdRef = useRef(0);
  useEffect(() => {
    renameRequestIdRef.current += 1;
    setEditValue(title);
    setDisplayTitle(title);
  }, [title]);
  const startEditing = () => {
    flushSync(() => {
      setEditValue(displayTitle);
      setIsEditing(true);
    });
  };
  const cancel = () => setIsEditing(false);
  const save = () => {
    const trimmed = (inputRef.current?.value ?? editValue).trim();
    if (trimmed === '' || trimmed === displayTitle) {
      setIsEditing(false);
      return;
    }
    setDisplayTitle(trimmed);
    setIsEditing(false);
    const renameRequestId = ++renameRequestIdRef.current;
    void Promise.resolve(onRename(trimmed)).then(
      (accepted) => {
        if (
          accepted !== false ||
          renameRequestId !== renameRequestIdRef.current
        )
          return;
        setEditValue(title);
        setDisplayTitle(title);
      },
      () => {
        if (renameRequestId !== renameRequestIdRef.current) return;
        setEditValue(title);
        setDisplayTitle(title);
      },
    );
  };
  if (isEditing)
    return (
      <span className="console-detail-title-text console-detail-title-text--editing">
        <input
          aria-label="Edit title"
          className="console-detail-title-input"
          ref={inputRef}
          onChange={(event) => setEditValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Enter') save();
            if (event.key === 'Escape') cancel();
          }}
          type="text"
          value={editValue}
        />
        <button
          className="console-detail-title-save"
          onClick={save}
          type="button"
        >
          Save
        </button>
        <button
          className="console-detail-title-cancel"
          onClick={cancel}
          type="button"
        >
          Cancel
        </button>
      </span>
    );
  return (
    <span className="console-detail-title-text">
      {displayTitle}
      <button
        aria-label="Edit title"
        className="console-detail-title-edit"
        onClick={startEditing}
        type="button"
      >
        Edit
      </button>
    </span>
  );
};
