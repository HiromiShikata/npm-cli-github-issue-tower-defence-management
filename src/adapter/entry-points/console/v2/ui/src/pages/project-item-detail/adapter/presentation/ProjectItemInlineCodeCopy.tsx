import { useEffect, useRef, useState } from 'react';
import { copyTextToClipboard } from './ProjectItemClipboard';

type InlineCodeCopyState = 'idle' | 'copied' | 'failed';

const COPIED_FEEDBACK_MS = 1500;

export const ProjectItemInlineCodeCopy = ({ code }: { code: string }) => {
  const [copyState, setCopyState] = useState<InlineCodeCopyState>('idle');
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    },
    [],
  );

  const handleActivate = async () => {
    try {
      await copyTextToClipboard(code);
      setCopyState('copied');
    } catch (error) {
      console.error(error);
      setCopyState('failed');
    }
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current);
    }
    resetTimerRef.current = setTimeout(() => {
      setCopyState('idle');
      resetTimerRef.current = null;
    }, COPIED_FEEDBACK_MS);
  };

  return (
    <>
      <button
        aria-label={
          copyState === 'copied'
            ? 'Code copied to clipboard'
            : copyState === 'failed'
              ? 'Copying to the clipboard failed'
              : undefined
        }
        className="console-inline-code-copy-trigger"
        onClick={handleActivate}
        type="button"
      >
        <code>{code}</code>
      </button>
      {copyState !== 'idle' && (
        <span className="console-inline-code-copy-tooltip" role="status">
          {copyState === 'copied' ? 'Copied' : 'Copy failed'}
        </span>
      )}
    </>
  );
};
