import { ConsoleCopyUrlButton } from '../detail/ConsoleCopyUrlButton';

export type ConsoleCreatedTaskUrlToastProps = {
  url: string;
  onDismiss: () => void;
};

export const ConsoleCreatedTaskUrlToast = ({
  url,
  onDismiss,
}: ConsoleCreatedTaskUrlToastProps) => (
  <div className="console-created-task-url-toast" role="status" aria-live="polite">
    <span>Task created</span>
    <ConsoleCopyUrlButton url={url} />
    <button type="button" onClick={onDismiss}>
      Dismiss
    </button>
  </div>
);
