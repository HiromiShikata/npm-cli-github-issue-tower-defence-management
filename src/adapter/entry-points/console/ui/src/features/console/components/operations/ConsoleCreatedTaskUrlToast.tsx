import { ConsoleCopyUrlButton } from '../detail/ConsoleCopyUrlButton';

const consoleCreatedTaskUrlToastRole = 'group';

export type ConsoleCreatedTaskUrlToastProps = {
  url: string;
  onDismiss: () => void;
};

export const ConsoleCreatedTaskUrlToast = ({
  url,
  onDismiss,
}: ConsoleCreatedTaskUrlToastProps) => (
  <fieldset
    className="console-created-task-url-toast"
    role={consoleCreatedTaskUrlToastRole}
    aria-label="Task created"
  >
    <span>Task created</span>
    <ConsoleCopyUrlButton url={url} />
    <button type="button" onClick={onDismiss} aria-label="Dismiss created task">
      Dismiss
    </button>
  </fieldset>
);
