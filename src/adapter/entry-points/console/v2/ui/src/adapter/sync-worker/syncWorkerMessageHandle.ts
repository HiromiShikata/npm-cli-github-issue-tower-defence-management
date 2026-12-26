import type { SyncWorkerStartMessage } from './syncWorkerStartMessage';
import { parseSyncWorkerStartMessage } from './syncWorkerStartMessage';

export const createSyncWorkerMessageHandler = ({
  startProjectSync,
  reportError,
}: {
  startProjectSync: (message: SyncWorkerStartMessage) => Promise<void>;
  reportError: (error: unknown) => void;
}): ((event: { data?: unknown }) => void) => {
  return (event) => {
    const startMessage = parseSyncWorkerStartMessage(event.data);
    if (startMessage === null) return;
    void startProjectSync(startMessage).catch(reportError);
  };
};
