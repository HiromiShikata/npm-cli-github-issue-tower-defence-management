import { CLIENT_DIAGNOSTICS_LEGACY_STORAGE_KEY } from '../logic/clientDiagnosticsRecorder';

export type ClientDiagnosticsLockManager = {
  request: (
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: object | null) => Promise<void>,
  ) => Promise<unknown>;
};

export type ClientDiagnosticsKeyLock = {
  holdForPageLifetime: (key: string) => void;
  withAbandonedKey: (
    key: string,
    recover: () => Promise<void>,
  ) => Promise<void>;
};

export const createClientDiagnosticsKeyLock = (
  locks: ClientDiagnosticsLockManager | null,
  isOnlyOpenWindow: () => Promise<boolean>,
): ClientDiagnosticsKeyLock => ({
  holdForPageLifetime: (key: string): void => {
    if (locks === null) return;
    void locks.request(
      key,
      {},
      async (): Promise<void> => new Promise<never>(() => undefined),
    );
  },
  withAbandonedKey: async (
    key: string,
    recover: () => Promise<void>,
  ): Promise<void> => {
    if (locks === null) {
      if (
        key === CLIENT_DIAGNOSTICS_LEGACY_STORAGE_KEY &&
        (await isOnlyOpenWindow())
      ) {
        await recover();
      }
      return;
    }
    await locks.request(key, { ifAvailable: true }, async (lock) => {
      if (lock === null) return;
      if (
        key !== CLIENT_DIAGNOSTICS_LEGACY_STORAGE_KEY ||
        (await isOnlyOpenWindow())
      ) {
        await recover();
      }
    });
  },
});
