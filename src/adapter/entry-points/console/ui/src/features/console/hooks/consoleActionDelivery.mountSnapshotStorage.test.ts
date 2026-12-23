import 'fake-indexeddb/auto';

import { CLIENT_DIAGNOSTICS_STORAGE_KEY } from '../logic/clientDiagnosticsRecorder';
import { hydrateConsoleActionQueue } from './consoleActionDelivery';

type DiagnosticEvent = Record<string, unknown>;

const diagnostics = (): DiagnosticEvent[] => {
  const raw = localStorage.getItem(CLIENT_DIAGNOSTICS_STORAGE_KEY);
  const parsed: unknown = raw === null ? [] : JSON.parse(raw);
  return Array.isArray(parsed)
    ? parsed.filter(
        (entry): entry is DiagnosticEvent =>
          entry !== null && typeof entry === 'object' && !Array.isArray(entry),
      )
    : [];
};

describe('mount snapshot storage diagnostics', () => {
  beforeEach(async () => {
    localStorage.clear();
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase('console-submit-queue');
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  });

  test('requests persistence and records origin and storage state on first hydration', async () => {
    const persist = jest.fn(async () => true);
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { persist },
    });

    await hydrateConsoleActionQueue();

    expect(persist).toHaveBeenCalledTimes(1);
    expect(diagnostics().at(-1)).toEqual(
      expect.objectContaining({
        type: 'mount_snapshot',
        origin: location.origin,
        storageCreated: true,
        storagePersisted: true,
      }),
    );
  });
});
