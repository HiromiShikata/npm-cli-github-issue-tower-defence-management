export const CONSOLE_VERSION_HEADER = 'X-Tdpm-Console-Version';
export const VERSION_RELOAD_ATTEMPT_STORAGE_KEY =
  'tdpm-console.versionReloadAttempt';

export const readConsoleServerVersion = (
  response: Pick<Response, 'headers'>,
): string | null => response.headers?.get(CONSOLE_VERSION_HEADER) ?? null;

export const isServerVersionSkewed = (
  serverVersion: string | null,
  bundleVersion: string,
): boolean => serverVersion !== null && serverVersion !== bundleVersion;

export const isVersionReloadBlocked = (
  storage: Storage,
  bundleVersion: string,
  serverVersion: string,
): boolean =>
  storage.getItem(VERSION_RELOAD_ATTEMPT_STORAGE_KEY) ===
  `${bundleVersion}->${serverVersion}`;

export const requestVersionReload = (
  storage: Storage,
  bundleVersion: string,
  serverVersion: string,
  reload: () => void,
): boolean => {
  const pair = `${bundleVersion}->${serverVersion}`;
  if (storage.getItem(VERSION_RELOAD_ATTEMPT_STORAGE_KEY) === pair) {
    console.error(`Console version mismatch persists for ${pair}`);
    return false;
  }
  storage.setItem(VERSION_RELOAD_ATTEMPT_STORAGE_KEY, pair);
  reload();
  return true;
};

export type PendingCreateTaskInput = {
  actionId?: string;
  pjcode: string;
  nameWithOwner: string;
  title: string;
  storyName: string;
  agentOptionId: string | null;
  body: string | null;
};

export const PENDING_CREATE_TASK_STORAGE_KEY = 'tdpm-console.pendingCreateTask';

export const PENDING_CREATE_TASK_SAVE_ID_STORAGE_KEY =
  'tdpm-console.pendingCreateTaskSaveId';

export const removePendingCreateTask = (storage: Storage): void => {
  storage.removeItem(PENDING_CREATE_TASK_STORAGE_KEY);
  storage.removeItem(PENDING_CREATE_TASK_SAVE_ID_STORAGE_KEY);
};

export const savePendingCreateTask = (
  storage: Storage,
  input: PendingCreateTaskInput,
): void => {
  storage.setItem(PENDING_CREATE_TASK_STORAGE_KEY, JSON.stringify(input));
  storage.setItem(
    PENDING_CREATE_TASK_SAVE_ID_STORAGE_KEY,
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
  );
};

const isPendingCreateTaskInput = (
  value: unknown,
): value is PendingCreateTaskInput => {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return false;
  const input = value as Record<string, unknown>;
  return (
    (input.actionId === undefined || typeof input.actionId === 'string') &&
    typeof input.pjcode === 'string' &&
    typeof input.nameWithOwner === 'string' &&
    typeof input.title === 'string' &&
    typeof input.storyName === 'string' &&
    (typeof input.agentOptionId === 'string' || input.agentOptionId === null) &&
    (typeof input.body === 'string' || input.body === null)
  );
};

const parsePendingCreateTask = (
  value: string,
): PendingCreateTaskInput | null => {
  try {
    const parsed: unknown = JSON.parse(value);
    if (isPendingCreateTaskInput(parsed)) return parsed;
    console.error('Invalid pending console create task input', parsed);
  } catch (error: unknown) {
    console.error('Invalid pending console create task JSON', error);
  }
  return null;
};

export const takePendingCreateTask = (
  storage: Storage,
): PendingCreateTaskInput | null => {
  const value = storage.getItem(PENDING_CREATE_TASK_STORAGE_KEY);
  if (value === null) return null;
  removePendingCreateTask(storage);
  return parsePendingCreateTask(value);
};

export const resumePendingCreateTask = async (
  storage: Storage,
  submit: (input: PendingCreateTaskInput) => Promise<void>,
  isRetryableError: (error: unknown) => boolean = () => false,
): Promise<boolean> => {
  const raw = storage.getItem(PENDING_CREATE_TASK_STORAGE_KEY);
  if (raw === null) return false;
  const saveId = storage.getItem(PENDING_CREATE_TASK_SAVE_ID_STORAGE_KEY);
  const input = parsePendingCreateTask(raw);
  if (input === null) {
    removePendingCreateTask(storage);
    return false;
  }
  const isReplacedDuringSubmit = (): boolean =>
    storage.getItem(PENDING_CREATE_TASK_STORAGE_KEY) !== raw ||
    storage.getItem(PENDING_CREATE_TASK_SAVE_ID_STORAGE_KEY) !== saveId;
  try {
    await submit(input);
  } catch (error: unknown) {
    if (!isRetryableError(error) && !isReplacedDuringSubmit()) {
      removePendingCreateTask(storage);
    }
    throw error;
  }
  if (!isReplacedDuringSubmit()) removePendingCreateTask(storage);
  return true;
};

export type ConsoleReloadGate = {
  beginBusy: () => () => void;
  setUnsentInput: (active: boolean) => void;
  requestReload: (serverVersion: string) => void;
};

export const createConsoleReloadGate = (
  reload: (serverVersion: string) => void | boolean | Promise<boolean>,
): ConsoleReloadGate => {
  let busyCount = 0;
  let unsentInputActive = false;
  let reloadRequested = false;
  let requestedServerVersion = '';
  let reloaded = false;
  let reloadPending = false;
  let reloadPendingTimeout: ReturnType<typeof setTimeout> | null = null;
  const isPageHidden = (): boolean =>
    typeof document !== 'undefined' && document.visibilityState === 'hidden';
  const tryReload = (): void => {
    if (
      reloadRequested &&
      !reloaded &&
      !reloadPending &&
      busyCount === 0 &&
      !unsentInputActive &&
      isPageHidden()
    ) {
      const result = reload(requestedServerVersion);
      if (result === undefined) {
        reloaded = true;
        return;
      }
      if (typeof result === 'boolean') {
        reloaded = result;
        return;
      }
      reloadPending = true;
      reloadPendingTimeout = setTimeout(() => {
        reloadPending = false;
        reloadPendingTimeout = null;
      }, 20000);
      void result.then((done) => {
        if (reloadPendingTimeout !== null) {
          clearTimeout(reloadPendingTimeout);
          reloadPendingTimeout = null;
        }
        reloadPending = false;
        reloaded = done;
      });
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', tryReload);
  }
  return {
    beginBusy: () => {
      busyCount += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        busyCount -= 1;
        tryReload();
      };
    },
    setUnsentInput: (active) => {
      unsentInputActive = active;
      tryReload();
    },
    requestReload: (serverVersion) => {
      reloadRequested = true;
      requestedServerVersion = serverVersion;
      tryReload();
    },
  };
};

export const wrapFetchWithVersionObserver =
  (
    baseFetch: typeof fetch,
    bundleVersion: string,
    gate: ConsoleReloadGate,
  ): typeof fetch =>
  async (input, init) => {
    const origin = globalThis.location?.origin ?? 'http://localhost';
    const requestTarget =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const requestUrl = new URL(requestTarget, origin);
    if (
      requestUrl.origin !== origin ||
      !requestUrl.pathname.startsWith('/api/')
    )
      return baseFetch(input, init);
    const release = gate.beginBusy();
    try {
      const response = await baseFetch(input, init);
      const serverVersion = readConsoleServerVersion(response);
      const requestMethod = (
        init?.method ??
        (typeof Request !== 'undefined' && input instanceof Request
          ? input.method
          : 'GET')
      ).toUpperCase();
      const isCreateIssueClientError =
        requestUrl.pathname === '/api/createissue' &&
        requestMethod === 'POST' &&
        response.status >= 400 &&
        response.status < 500;
      if (
        serverVersion !== null &&
        !isCreateIssueClientError &&
        isServerVersionSkewed(serverVersion, bundleVersion)
      ) {
        gate.requestReload(serverVersion);
      }
      return response;
    } finally {
      release();
    }
  };
