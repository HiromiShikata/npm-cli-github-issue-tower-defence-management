import { ConsoleCreatedTaskUrlToast } from './ConsoleCreatedTaskUrlToast';

const consoleCreatedTaskUrlToastStackRole = 'group';
const consoleCreatedTaskUrlToastStackLabel = 'Created tasks';
const consoleCreatedTaskUrlToastStackAccessibility = {
  role: consoleCreatedTaskUrlToastStackRole,
  'aria-label': consoleCreatedTaskUrlToastStackLabel,
};

export type ConsoleCreatedTaskUrlToastStackProps = {
  urls: readonly string[];
  onDismiss: (url: string) => void;
};

export const ConsoleCreatedTaskUrlToastStack = ({
  urls,
  onDismiss,
}: ConsoleCreatedTaskUrlToastStackProps) => {
  if (urls.length === 0) {
    return null;
  }

  return (
    <div
      className="console-created-task-url-toast-stack"
      {...consoleCreatedTaskUrlToastStackAccessibility}
    >
      {urls.map((url) => (
        <ConsoleCreatedTaskUrlToast
          key={url}
          url={url}
          onDismiss={() => onDismiss(url)}
        />
      ))}
    </div>
  );
};
