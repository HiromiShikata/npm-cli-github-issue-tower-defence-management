import { useCallback, useState } from 'react';
import {
  type CommentFoldSettings,
  readCommentFoldSettings,
  writeCommentFoldSettings,
} from '../logic/commentFoldSettings';

export type ConsoleCommentFoldSettingsState = {
  saved: CommentFoldSettings;
  draft: CommentFoldSettings;
  openDraft: () => void;
  changeDraftOldestCount: (count: number) => void;
  changeDraftLatestCount: (count: number) => void;
  saveDraft: () => void;
};

export const useConsoleCommentFoldSettings =
  (): ConsoleCommentFoldSettingsState => {
    const [saved, setSaved] = useState<CommentFoldSettings>(
      readCommentFoldSettings,
    );
    const [draft, setDraft] = useState<CommentFoldSettings>(saved);

    const openDraft = useCallback(() => {
      setDraft(saved);
    }, [saved]);

    const changeDraftOldestCount = useCallback((count: number) => {
      setDraft((prev) => ({ ...prev, oldestCount: count }));
    }, []);

    const changeDraftLatestCount = useCallback((count: number) => {
      setDraft((prev) => ({ ...prev, latestCount: count }));
    }, []);

    const saveDraft = useCallback(() => {
      writeCommentFoldSettings(draft);
      setSaved(draft);
    }, [draft]);

    return {
      saved,
      draft,
      openDraft,
      changeDraftOldestCount,
      changeDraftLatestCount,
      saveDraft,
    };
  };
