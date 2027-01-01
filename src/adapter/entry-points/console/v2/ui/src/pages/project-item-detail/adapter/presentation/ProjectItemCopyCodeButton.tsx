import { useEffect, useRef, useState } from 'react';
import { copyTextToClipboard } from './ProjectItemClipboard';

type CopyCodeState = 'idle' | 'copied' | 'failed';

const COPIED_FEEDBACK_MS = 1500;

export const ProjectItemCopyCodeButton = ({ code }: { code: string }) => {
  const [copyState, setCopyState] = useState<CopyCodeState>('idle');
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    },
    [],
  );

  const handleCopy = async () => {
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

  const text =
    copyState === 'copied'
      ? 'Copied'
      : copyState === 'failed'
        ? 'Copy failed'
        : 'Copy code';
  const ariaLabel =
    copyState === 'copied'
      ? 'Code copied to clipboard'
      : copyState === 'failed'
        ? 'Copying to the clipboard failed'
        : 'Copy code';

  return (
    <button
      aria-label={ariaLabel}
      className="console-copy-code-button"
      onClick={handleCopy}
      type="button"
    >
      {text}
    </button>
  );
};
