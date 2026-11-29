import {
  CONSOLE_VERSION_HEADER,
  createConsoleReloadGate,
  isServerVersionSkewed,
  isVersionReloadBlocked,
  PENDING_CREATE_TASK_STORAGE_KEY,
  type PendingCreateTaskInput,
  requestVersionReload,
  resumePendingCreateTask,
  savePendingCreateTask,
  takePendingCreateTask,
  VERSION_RELOAD_ATTEMPT_STORAGE_KEY,
  wrapFetchWithVersionObserver,
} from './consoleVersionSkew';

class MapStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const pendingInput: PendingCreateTaskInput = {
  pjcode: 'acme',
  nameWithOwner: 'acme/portal',
  title: 'Task after reload',
  storyName: 'Story',
  agentOptionId: null,
  body: null,
};

describe('console version skew helpers', () => {
  it('guards repeated reloads for the same bundle/server version pair', () => {
    const storage = new MapStorage();
    const reload = jest.fn();
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    expect(requestVersionReload(storage, '1.0.0', '2.0.0', reload)).toBe(true);
    expect(storage.getItem(VERSION_RELOAD_ATTEMPT_STORAGE_KEY)).toBe(
      '1.0.0->2.0.0',
    );
    expect(requestVersionReload(storage, '1.0.0', '2.0.0', reload)).toBe(false);
    expect(requestVersionReload(storage, '1.0.0', '3.0.0', reload)).toBe(true);

    expect(reload).toHaveBeenCalledTimes(2);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('1.0.0->2.0.0'),
    );
    errorSpy.mockRestore();
  });

  it.each([
    { name: 'null server version', serverVersion: null, expected: false },
    { name: 'equal versions', serverVersion: '1.0.0', expected: false },
    { name: 'different versions', serverVersion: '2.0.0', expected: true },
    { name: 'empty server version', serverVersion: '', expected: true },
  ])('returns $expected for $name', ({ serverVersion, expected }) => {
    expect(isServerVersionSkewed(serverVersion, '1.0.0')).toBe(expected);
  });

  it('resumes a stored create task once and removes it after submission', async () => {
    const storage = new MapStorage();
    savePendingCreateTask(storage, pendingInput);
    const submit = jest.fn().mockResolvedValue(undefined);

    await expect(resumePendingCreateTask(storage, submit)).resolves.toBe(true);
    await expect(resumePendingCreateTask(storage, submit)).resolves.toBe(false);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(pendingInput);
    expect(storage.getItem(PENDING_CREATE_TASK_STORAGE_KEY)).toBeNull();
  });

  it('keeps the stored create task until its submission settles', async () => {
    const storage = new MapStorage();
    savePendingCreateTask(storage, pendingInput);
    const storedDuringSubmit: (string | null)[] = [];
    const submit = jest.fn(async () => {
      storedDuringSubmit.push(storage.getItem(PENDING_CREATE_TASK_STORAGE_KEY));
    });

    await expect(resumePendingCreateTask(storage, submit)).resolves.toBe(true);
    expect(storedDuringSubmit[0]).not.toBeNull();
    expect(storage.getItem(PENDING_CREATE_TASK_STORAGE_KEY)).toBeNull();
  });

  it('keeps a task that the submission saved again for another reload', async () => {
    const storage = new MapStorage();
    savePendingCreateTask(storage, pendingInput);
    const savedAgain = { ...pendingInput, title: 'Created after reload' };
    const submit = jest.fn(async () => {
      savePendingCreateTask(storage, savedAgain);
    });

    await resumePendingCreateTask(storage, submit);
    expect(takePendingCreateTask(storage)).toEqual(savedAgain);
  });

  it('removes the stored create task when the submission fails', async () => {
    const storage = new MapStorage();
    savePendingCreateTask(storage, pendingInput);
    const submit = jest.fn().mockRejectedValue(new Error('not created'));

    await expect(resumePendingCreateTask(storage, submit)).rejects.toThrow(
      'not created',
    );
    expect(storage.getItem(PENDING_CREATE_TASK_STORAGE_KEY)).toBeNull();
  });

  it('keeps the stored create task when the submission saves an identical entry again', async () => {
    const storage = new MapStorage();
    savePendingCreateTask(storage, pendingInput);
    const submit = jest.fn(async () => {
      savePendingCreateTask(storage, pendingInput);
    });

    await expect(resumePendingCreateTask(storage, submit)).resolves.toBe(true);
    expect(takePendingCreateTask(storage)).toEqual(pendingInput);
  });

  it('keeps the stored create task when the submission fails with a retryable error', async () => {
    const storage = new MapStorage();
    savePendingCreateTask(storage, pendingInput);
    const submit = jest.fn().mockRejectedValue(new Error('unconfirmed'));

    await expect(
      resumePendingCreateTask(storage, submit, () => true),
    ).rejects.toThrow('unconfirmed');
    expect(takePendingCreateTask(storage)).toEqual(pendingInput);
  });

  it.each([
    ['1.0.0', '2.0.0', '1.0.0->2.0.0', true],
    ['1.0.0', '2.0.0', '1.0.0->3.0.0', false],
    ['1.0.0', '2.0.0', null, false],
  ])(
    'reports a blocked version reload for bundle %s and server %s when stored pair is %s',
    (bundleVersion, serverVersion, storedPair, expected) => {
      const storage = new MapStorage();
      if (storedPair !== null) {
        storage.setItem(VERSION_RELOAD_ATTEMPT_STORAGE_KEY, storedPair);
      }
      expect(
        isVersionReloadBlocked(storage, bundleVersion, serverVersion),
      ).toBe(expected);
    },
  );

  it('resumes with the action id saved with the create task so a retry reuses it', async () => {
    const storage = new MapStorage();
    savePendingCreateTask(storage, {
      ...pendingInput,
      actionId: 'action-saved-1',
    });
    const submit = jest.fn().mockResolvedValue(undefined);

    await expect(resumePendingCreateTask(storage, submit)).resolves.toBe(true);
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ actionId: 'action-saved-1' }),
    );
  });

  it('removes invalid pending input and reports the invalid value', () => {
    const storage = new MapStorage();
    storage.setItem(
      PENDING_CREATE_TASK_STORAGE_KEY,
      JSON.stringify({ title: 3 }),
    );
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    expect(takePendingCreateTask(storage)).toBeNull();
    expect(storage.getItem(PENDING_CREATE_TASK_STORAGE_KEY)).toBeNull();
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

const setPageVisibility = (state: 'visible' | 'hidden'): void => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('console reload gate', () => {
  beforeEach(() => {
    setPageVisibility('hidden');
  });

  afterEach(() => {
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('reloads an idle requested gate once', () => {
    const reload = jest.fn();
    const gate = createConsoleReloadGate(reload);

    gate.requestReload('2.0.0');
    gate.requestReload('2.0.0');

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('defers reload while busy and releases only once', () => {
    const reload = jest.fn();
    const gate = createConsoleReloadGate(reload);
    const release = gate.beginBusy();

    gate.requestReload('2.0.0');
    expect(reload).not.toHaveBeenCalled();
    release();
    release();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('defers reload while unsent input is active', () => {
    const reload = jest.fn();
    const gate = createConsoleReloadGate(reload);

    gate.setUnsentInput(true);
    gate.requestReload('2.0.0');
    expect(reload).not.toHaveBeenCalled();
    gate.setUnsentInput(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('never reloads while the page is visible, even with no busy hold or unsent input', () => {
    const reload = jest.fn();
    const gate = createConsoleReloadGate(reload);

    setPageVisibility('visible');
    gate.requestReload('2.0.0');
    gate.setUnsentInput(false);

    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads a version requested while visible once the page becomes hidden', () => {
    const reload = jest.fn();
    const gate = createConsoleReloadGate(reload);

    setPageVisibility('visible');
    gate.requestReload('2.0.0');
    expect(reload).not.toHaveBeenCalled();
    setPageVisibility('hidden');

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('waits for the next hidden when the page is visible again before the held reload runs', () => {
    const reload = jest.fn();
    const gate = createConsoleReloadGate(reload);
    const release = gate.beginBusy();

    gate.requestReload('2.0.0');
    setPageVisibility('visible');
    release();
    expect(reload).not.toHaveBeenCalled();

    setPageVisibility('hidden');
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('wrapFetchWithVersionObserver', () => {
  beforeEach(() => {
    setPageVisibility('hidden');
  });

  afterEach(() => {
    Reflect.deleteProperty(document, 'visibilityState');
  });

  const responseWithVersion = (version: string | null): Response =>
    ({
      headers: new Headers(
        version === null ? {} : { [CONSOLE_VERSION_HEADER]: version },
      ),
    }) as Response;

  it.each([
    {
      name: 'different version on a successful create',
      url: '/api/createissue',
      version: '2.0.0',
      reloads: 1,
      status: 200,
      method: 'POST',
    },
    {
      name: 'different version on a failed create',
      url: '/api/createissue',
      version: '2.0.0',
      reloads: 0,
      status: 400,
      method: 'POST',
    },
    {
      name: 'matching api version',
      url: '/api/createissue',
      version: '1.0.0',
      reloads: 0,
      status: 200,
      method: 'POST',
    },
    {
      name: 'non-api path',
      url: '/index.html',
      version: '2.0.0',
      reloads: 0,
      status: 200,
      method: undefined,
    },
  ])('handles $name', async ({ url, version, reloads, status, method }) => {
    const reload = jest.fn();
    const gate = createConsoleReloadGate(reload);
    const baseFetch = jest
      .fn()
      .mockResolvedValue({ ...responseWithVersion(version), status });
    const observedFetch = wrapFetchWithVersionObserver(
      baseFetch,
      '1.0.0',
      gate,
    );

    const response = await observedFetch(
      url,
      method === undefined ? undefined : { method },
    );

    expect(response).toBeInstanceOf(Object);
    expect(baseFetch).toHaveBeenCalledWith(
      url,
      method === undefined ? undefined : { method },
    );
    expect(reload).toHaveBeenCalledTimes(reloads);
  });

  it('holds the busy gate until an api response settles', async () => {
    setPageVisibility('hidden');
    let resolveResponse: (response: Response) => void = () => {};
    const responsePromise = new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });
    const reload = jest.fn();
    const gate = createConsoleReloadGate(reload);
    const observedFetch = wrapFetchWithVersionObserver(
      jest.fn().mockReturnValue(responsePromise),
      '1.0.0',
      gate,
    );

    const request = observedFetch('/api/projects');
    gate.requestReload('2.0.0');
    expect(reload).not.toHaveBeenCalled();
    resolveResponse(responseWithVersion('1.0.0'));
    await request;
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
