import { useCallback, useEffect, useState } from 'react';
import {
  type CommentFoldSettings,
  readCommentFoldSettings,
  writeCommentFoldSettings,
} from '../logic/commentFoldSettings';

export type ConsoleCommentFoldSettingsState = {
  saved: CommentFoldSettings;
  draft: CommentFoldSettings;
  changeDraftOldestCount: (count: number) => void;
  changeDraftLatestCount: (count: number) => void;
  save: () => void;
};

export const useConsoleCommentFoldSettings = (
  isMaxSettingsOpen: boolean,
): ConsoleCommentFoldSettingsState => {
  const [saved, setSaved] = useState<CommentFoldSettings>(
    readCommentFoldSettings,
  );
  const [draft, setDraft] = useState<CommentFoldSettings>(saved);

  useEffect(() => {
    if (isMaxSettingsOpen) {
      setDraft(saved);
    }
  }, [isMaxSettingsOpen, saved]);

  const changeDraftOldestCount = useCallback((count: number) => {
    setDraft((prev) => ({ ...prev, oldestCount: count }));
  }, []);

  const changeDraftLatestCount = useCallback((count: number) => {
    setDraft((prev) => ({ ...prev, latestCount: count }));
  }, []);

  const save = useCallback(() => {
    writeCommentFoldSettings(draft);
    setSaved(draft);
  }, [draft]);

  return {
    saved,
    draft,
    changeDraftOldestCount,
    changeDraftLatestCount,
    save,
  };
};
