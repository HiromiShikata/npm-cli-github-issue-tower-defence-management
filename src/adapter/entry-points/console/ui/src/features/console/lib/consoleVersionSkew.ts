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
  pjcode: string;
  nameWithOwner: string;
  title: string;
  storyName: string;
  agentOptionId: string | null;
  body: string | null;
};

export const PENDING_CREATE_TASK_STORAGE_KEY = 'tdpm-console.pendingCreateTask';

export const removePendingCreateTask = (storage: Storage): void => {
  storage.removeItem(PENDING_CREATE_TASK_STORAGE_KEY);
};

export const savePendingCreateTask = (
  storage: Storage,
  input: PendingCreateTaskInput,
): void => {
  storage.setItem(PENDING_CREATE_TASK_STORAGE_KEY, JSON.stringify(input));
};

const isPendingCreateTaskInput = (
  value: unknown,
): value is PendingCreateTaskInput => {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return false;
  const input = value as Record<string, unknown>;
  return (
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
  storage.removeItem(PENDING_CREATE_TASK_STORAGE_KEY);
  return parsePendingCreateTask(value);
};

// The stored entry is removed only after the submit settles, so a reload
// during the submit leaves it for the next page load to resume. An entry the
// attempt saved again for another reload is kept.
export const resumePendingCreateTask = async (
  storage: Storage,
  submit: (input: PendingCreateTaskInput) => Promise<void>,
): Promise<boolean> => {
  const raw = storage.getItem(PENDING_CREATE_TASK_STORAGE_KEY);
  if (raw === null) return false;
  const input = parsePendingCreateTask(raw);
  if (input === null) {
    removePendingCreateTask(storage);
    return false;
  }
  try {
    await submit(input);
  } finally {
    if (storage.getItem(PENDING_CREATE_TASK_STORAGE_KEY) === raw) {
      removePendingCreateTask(storage);
    }
  }
  return true;
};

export type ConsoleReloadGate = {
  beginBusy: () => () => void;
  setUnsentInput: (active: boolean) => void;
  requestReload: (serverVersion: string) => void;
};

export const createConsoleReloadGate = (
  reload: (serverVersion: string) => void,
): ConsoleReloadGate => {
  let busyCount = 0;
  let unsentInputActive = false;
  let reloadRequested = false;
  let requestedServerVersion = '';
  let reloaded = false;
  const tryReload = (): void => {
    if (reloadRequested && !reloaded && busyCount === 0 && !unsentInputActive) {
      reloaded = true;
      reload(requestedServerVersion);
    }
  };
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
