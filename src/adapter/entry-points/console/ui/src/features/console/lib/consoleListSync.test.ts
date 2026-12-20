import {
  createConsoleListScheduler,
  type ConsoleListSchedulerState,
} from './consoleListSync';

const listResponse = (revision: number) => ({
  revision,
  tabs: { todo: [{ itemId: 'item-1', title: `revision-${revision}` }] },
});

describe('console list sync', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('renders cached lists before waiting for any network request', async () => {
    const fetchList = jest.fn(() => new Promise(() => undefined));
    const scheduler = createConsoleListScheduler({
      pjcode: 'acme',
      fetchList,
      loadCachedLists: jest.fn(async () => listResponse(4)),
      saveLists: jest.fn(),
    });

    const state = await scheduler.load();

    expect(state.lists).toEqual(listResponse(4).tabs);
    expect(fetchList).not.toHaveBeenCalled();
  });

  it.each([
    {
      trigger: 'online event',
      dispatch: () => window.dispatchEvent(new Event('online')),
    },
    {
      trigger: 'visible event',
      dispatch: () => document.dispatchEvent(new Event('visibilitychange')),
    },
    {
      trigger: 'sixty second interval',
      dispatch: () => jest.advanceTimersByTime(60_000),
    },
  ])(
    'starts one delta request for the $trigger',
    async ({ trigger, dispatch }) => {
      if (trigger === 'visible event') {
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value: 'visible',
        });
      }
      const requests: Array<() => void> = [];
      const fetchList = jest.fn(
        () =>
          new Promise<
            typeof listResponse extends (...args: never[]) => infer T ? T : never
          >((resolve) => requests.push(() => resolve(listResponse(5)))),
      );
      const scheduler = createConsoleListScheduler({
        pjcode: 'acme',
        fetchList,
        loadCachedLists: jest.fn(async () => listResponse(4)),
        saveLists: jest.fn(),
      });
      scheduler.start();
      await Promise.resolve();
      fetchList.mockClear();

      dispatch();

      expect(fetchList).toHaveBeenCalledTimes(1);
      requests[0]?.();
      await Promise.resolve();
    },
  );

  it('coalesces triggers while a request is in flight into one follow-up pass', async () => {
    let resolveRequest: (value: ReturnType<typeof listResponse>) => void = () =>
      undefined;
    const fetchList = jest.fn(
      () =>
        new Promise<ReturnType<typeof listResponse>>((resolve) => {
          resolveRequest = resolve;
        }),
    );
    const scheduler = createConsoleListScheduler({
      pjcode: 'acme',
      fetchList,
      loadCachedLists: jest.fn(async () => listResponse(4)),
      saveLists: jest.fn(),
    });
    scheduler.start();
    await Promise.resolve();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
    jest.advanceTimersByTime(60_000);
    expect(fetchList).toHaveBeenCalledTimes(1);

    resolveRequest(listResponse(5));
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchList).toHaveBeenCalledTimes(2);
  });

  it.each([
    { failure: 'timeout', error: new DOMException('aborted', 'AbortError') },
    { failure: 'network failure', error: new Error('network unavailable') },
  ])('reports $failure as an error state', async ({ error }) => {
    const fetchList = jest.fn(async () => {
      throw error;
    });
    const onState = jest.fn<void, [ConsoleListSchedulerState]>();
    const scheduler = createConsoleListScheduler({
      pjcode: 'acme',
      fetchList,
      loadCachedLists: jest.fn(async () => listResponse(4)),
      saveLists: jest.fn(),
      onState,
      requestTimeoutMs: 10,
    });
    scheduler.start();
    await Promise.resolve();
    window.dispatchEvent(new Event('online'));
    await Promise.resolve();

    expect(onState).toHaveBeenLastCalledWith(
      expect.objectContaining({ error: expect.any(Error) }),
    );
  });

  it('aborts a request at the configured timeout and reports the timeout', async () => {
    let requestSignal: AbortSignal | undefined;
    const fetchList = jest.fn(
      (_pjcode: string, options: { signal: AbortSignal }) => {
        requestSignal = options.signal;
        return new Promise<typeof listResponse>(() => undefined);
      },
    );
    const onState = jest.fn<void, [ConsoleListSchedulerState]>();
    const scheduler = createConsoleListScheduler({
      pjcode: 'acme',
      fetchList,
      loadCachedLists: jest.fn(async () => listResponse(4)),
      saveLists: jest.fn(),
      onState,
      requestTimeoutMs: 10,
    });
    scheduler.start();
    await Promise.resolve();
    window.dispatchEvent(new Event('online'));
    jest.advanceTimersByTime(10);
    await Promise.resolve();

    expect(requestSignal?.aborted).toBe(true);
    expect(onState).toHaveBeenLastCalledWith(
      expect.objectContaining({ error: expect.any(Error) }),
    );
  });

  it('aborts the previous project request when switching projects', async () => {
    const fetchList = jest.fn(
      (_pjcode: string, options: { signal: AbortSignal }) =>
        new Promise<typeof listResponse>((resolve, reject) => {
          options.signal.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
          void resolve;
        }),
    );
    const scheduler = createConsoleListScheduler({
      pjcode: 'acme',
      fetchList,
      loadCachedLists: jest.fn(async () => listResponse(4)),
      saveLists: jest.fn(),
    });
    scheduler.start();
    await Promise.resolve();

    scheduler.switchProject('beta');

    expect(fetchList.mock.calls[0]?.[1].signal.aborted).toBe(true);
  });

  it('aborts the old request and immediately requests the switched-to project', async () => {
    const requests: Array<{ pjcode: string; signal: AbortSignal }> = [];
    const fetchList = jest.fn(
      (pjcode: string, options: { signal: AbortSignal }) => {
        requests.push({ pjcode, signal: options.signal });
        return new Promise<ReturnType<typeof listResponse>>(() => undefined);
      },
    );
    const scheduler = createConsoleListScheduler({
      pjcode: 'acme',
      fetchList,
      loadCachedLists: jest.fn(async () => listResponse(4)),
      saveLists: jest.fn(),
    });

    scheduler.start();
    await Promise.resolve();
    window.dispatchEvent(new Event('online'));
    await Promise.resolve();
    scheduler.switchProject('beta');
    await Promise.resolve();

    expect(requests.map((request) => request.pjcode)).toEqual(['acme', 'beta']);
    expect(requests[0]?.signal.aborted).toBe(true);
  });

  it('stops listeners and keeps a second start from duplicating requests', async () => {
    const fetchList = jest.fn(async () => listResponse(5));
    const scheduler = createConsoleListScheduler({
      pjcode: 'acme',
      fetchList,
      loadCachedLists: jest.fn(async () => listResponse(4)),
      saveLists: jest.fn(),
    });

    scheduler.start();
    await Promise.resolve();
    scheduler.start();
    await Promise.resolve();
    fetchList.mockClear();
    window.dispatchEvent(new Event('online'));
    await Promise.resolve();
    expect(fetchList).toHaveBeenCalledTimes(1);

    scheduler.stop();
    fetchList.mockClear();
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
    jest.advanceTimersByTime(60_000);
    await Promise.resolve();
    expect(fetchList).not.toHaveBeenCalled();
  });

  it('removes the exact online and visibilitychange listeners on stop', async () => {
    const windowAdd = jest.spyOn(window, 'addEventListener');
    const documentAdd = jest.spyOn(document, 'addEventListener');
    const windowRemove = jest.spyOn(window, 'removeEventListener');
    const documentRemove = jest.spyOn(document, 'removeEventListener');
    const scheduler = createConsoleListScheduler({
      pjcode: 'acme',
      fetchList: jest.fn(async () => listResponse(5)),
      loadCachedLists: jest.fn(async () => listResponse(4)),
      saveLists: jest.fn(),
    });

    scheduler.start();
    await Promise.resolve();
    scheduler.stop();

    const onlineHandler = windowAdd.mock.calls.find(
      ([eventName]) => eventName === 'online',
    )?.[1];
    const visibilityHandler = documentAdd.mock.calls.find(
      ([eventName]) => eventName === 'visibilitychange',
    )?.[1];
    expect(windowRemove).toHaveBeenCalledWith('online', onlineHandler);
    expect(documentRemove).toHaveBeenCalledWith(
      'visibilitychange',
      visibilityHandler,
    );
  });

  it('leaves cached lists visible after a request times out', async () => {
    const fetchList = jest.fn(
      (_pjcode: string, _options: { signal: AbortSignal }) =>
        new Promise<ReturnType<typeof listResponse>>(() => undefined),
    );
    const states: ConsoleListSchedulerState[] = [];
    const scheduler = createConsoleListScheduler({
      pjcode: 'acme',
      fetchList,
      loadCachedLists: jest.fn(async () => listResponse(4)),
      saveLists: jest.fn(),
      onState: (state) => states.push(state),
      requestTimeoutMs: 10,
    });

    await scheduler.load();
    scheduler.start();
    await Promise.resolve();
    window.dispatchEvent(new Event('online'));
    jest.advanceTimersByTime(10);
    await Promise.resolve();

    expect(states.at(-1)).toEqual(
      expect.objectContaining({
        lists: listResponse(4).tabs,
        error: expect.any(Error),
      }),
    );
  });
});
