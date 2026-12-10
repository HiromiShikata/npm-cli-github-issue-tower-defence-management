import { useEffect } from 'react';
import { ACTION_TOAST_DELAY_MS } from '../../logic/actionToast';

export type ConsoleSavedNoticeToastProps = {
  message: string;
  onDismiss: () => void;
};

export const ConsoleSavedNoticeToast = ({
  message,
  onDismiss,
}: ConsoleSavedNoticeToastProps) => {
  useEffect(() => {
    const timeoutId = window.setTimeout(onDismiss, ACTION_TOAST_DELAY_MS);
    return () => window.clearTimeout(timeoutId);
  }, [onDismiss]);

  return (
    <div className="console-saved-notice-toast" role="status">
      {message}
    </div>
  );
};
