import { useEffect, useRef } from 'react';
import { ACTION_TOAST_DELAY_MS } from '../../logic/actionToast';

export type ConsoleSavedNoticeToastProps = {
  message: string;
  onDismiss: () => void;
};

export const ConsoleSavedNoticeToast = ({
  message,
  onDismiss,
}: ConsoleSavedNoticeToastProps) => {
  const onDismissRef = useRef(onDismiss);

  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    const timeoutId = window.setTimeout(
      () => onDismissRef.current(),
      ACTION_TOAST_DELAY_MS,
    );
    return () => window.clearTimeout(timeoutId);
  }, []);

  return (
    <div className="console-saved-notice-toast" role="status">
      {message}
    </div>
  );
};
