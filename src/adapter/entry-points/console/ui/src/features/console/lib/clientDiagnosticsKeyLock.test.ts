import { CLIENT_DIAGNOSTICS_LEGACY_STORAGE_KEY } from '../logic/clientDiagnosticsRecorder';
import {
  type ClientDiagnosticsLockManager,
  createClientDiagnosticsKeyLock,
} from './clientDiagnosticsKeyLock';

type LockRequest = {
  name: string;
  options: { ifAvailable?: boolean };
  callback: (lock: object | null) => Promise<void>;
};

const createLockManager = (lock: object | null) => {
  const requests: LockRequest[] = [];
  const manager: ClientDiagnosticsLockManager = {
    request: (name, options, callback) => {
      requests.push({ name, options, callback });
      return callback(lock);
    },
  };
  return { manager, requests };
};

describe('client diagnostics key lock', () => {
  it('holds a page key lock for the lifetime of the page', async () => {
    const { manager, requests } = createLockManager({});
    const keyLock = createClientDiagnosticsKeyLock(manager, async () => true);

    keyLock.holdForPageLifetime('console-client-diagnostics:page');
    await Promise.resolve();

    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual(
      expect.objectContaining({
        name: 'console-client-diagnostics:page',
        options: {},
      }),
    );
    let callbackSettled = false;
    const callbackPromise = requests[0].callback({}).finally(() => {
      callbackSettled = true;
    });
    await Promise.resolve();
    expect(callbackSettled).toBe(false);
    void callbackPromise;
  });

  it('recovers a key only when its lock is available and waits for recovery', async () => {
    const { manager, requests } = createLockManager({});
    const keyLock = createClientDiagnosticsKeyLock(manager, async () => true);
    let recoverStarted = false;
    let releaseRecovery: () => void = () => undefined;
    const recoveryFinished = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });

    const recovery = keyLock.withAbandonedKey(
      'console-client-diagnostics:page',
      async () => {
        recoverStarted = true;
        await recoveryFinished;
      },
    );

    await Promise.resolve();
    expect(requests[0]).toEqual(
      expect.objectContaining({
        name: 'console-client-diagnostics:page',
        options: { ifAvailable: true },
      }),
    );
    expect(recoverStarted).toBe(true);

    let recoverySettled = false;
    void recovery.finally(() => {
      recoverySettled = true;
    });
    await Promise.resolve();
    expect(recoverySettled).toBe(false);

    releaseRecovery();
    await recovery;
    expect(recoverySettled).toBe(true);
  });

  it('does not recover a page key when its lock is held', async () => {
    const { manager, requests } = createLockManager(null);
    const keyLock = createClientDiagnosticsKeyLock(manager, async () => true);
    const recover = jest.fn(async () => undefined);

    await keyLock.withAbandonedKey('console-client-diagnostics:page', recover);

    expect(requests[0].options).toEqual({ ifAvailable: true });
    expect(recover).not.toHaveBeenCalled();
  });

  it('recovers the legacy key without Web Locks and leaves page keys untouched', async () => {
    const keyLock = createClientDiagnosticsKeyLock(null, async () => true);
    const recover = jest.fn(async () => undefined);

    keyLock.holdForPageLifetime('console-client-diagnostics:page');
    await keyLock.withAbandonedKey(
      CLIENT_DIAGNOSTICS_LEGACY_STORAGE_KEY,
      recover,
    );
    await keyLock.withAbandonedKey('console-client-diagnostics:other', recover);

    expect(recover).toHaveBeenCalledTimes(1);
  });

  it('does not recover the legacy key while another window is open', async () => {
    const { manager, requests } = createLockManager({});
    const keyLock = createClientDiagnosticsKeyLock(manager, async () => false);
    const recover = jest.fn(async () => undefined);

    await keyLock.withAbandonedKey(
      CLIENT_DIAGNOSTICS_LEGACY_STORAGE_KEY,
      recover,
    );

    expect(requests[0].options).toEqual({ ifAvailable: true });
    expect(recover).not.toHaveBeenCalled();
  });

  it('recovers the legacy key when it is the only open window', async () => {
    const keyLock = createClientDiagnosticsKeyLock(null, async () => true);
    const recover = jest.fn(async () => undefined);

    await keyLock.withAbandonedKey(
      CLIENT_DIAGNOSTICS_LEGACY_STORAGE_KEY,
      recover,
    );

    expect(recover).toHaveBeenCalledTimes(1);
  });
});
