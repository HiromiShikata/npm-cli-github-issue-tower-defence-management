export type ConsoleListSchedulerState = {
  lists: Record<string, unknown>;
  revision?: number;
  error?: Error;
  isOffline?: boolean;
};

type Snapshot = { revision: number; tabs: Record<string, unknown> };

const isAbortError = (error: unknown): boolean =>
  error instanceof Error && error.name === 'AbortError';

export const createConsoleListScheduler = (input: {
  pjcode: string;
  fetchList: (
    pjcode: string,
    options: { signal: AbortSignal },
  ) => Promise<unknown>;
  loadCachedLists: (pjcode?: string) => Promise<Snapshot>;
  saveLists: (snapshot: Snapshot) => Promise<void>;
  onState?: (state: ConsoleListSchedulerState) => void;
  requestTimeoutMs?: number;
  refreshOnEvents?: boolean;
  enablePeriodicRefresh?: boolean;
}) => {
  let pjcode = input.pjcode;
  let activeController: AbortController | null = null;
  let inFlight = false;
  let queued = false;
  let stopped = true;
  let timer: ReturnType<typeof setInterval> | null = null;
  let onlineHandler: (() => void) | null = null;
  let visibilityHandler: (() => void) | null = null;
  let generation = 0;
  const state: ConsoleListSchedulerState = { lists: {} };
  const emit = (): void =>
    input.onState?.({ ...state, lists: { ...state.lists } });
  const run = async (): Promise<void> => {
    if (inFlight) {
      queued = true;
      return;
    }
    inFlight = true;
    const requestGeneration = generation;
    const controller = new AbortController();
    activeController = controller;
    const timeoutMs = input.requestTimeoutMs ?? 30000;
    const timeout = setTimeout(() => {
      controller.abort();
      if (requestGeneration === generation) {
        state.error = new Error('Console list request timed out');
        state.isOffline = true;
        emit();
      }
    }, timeoutMs);
    try {
      const request = input.fetchList(pjcode, { signal: controller.signal });
      void request.catch((error: unknown) => {
        if (
          requestGeneration === generation &&
          !(controller.signal.aborted && isAbortError(error))
        ) {
          state.error =
            error instanceof Error ? error : new Error(String(error));
          state.isOffline = true;
          emit();
        }
      });
      const snapshot = (await Promise.race([
        request,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error('Console list request timed out')),
            timeoutMs,
          ),
        ),
      ])) as Snapshot;
      if (requestGeneration !== generation) return;
      void Promise.resolve(input.saveLists(snapshot)).catch(() => undefined);
      state.lists = snapshot.tabs;
      state.revision = snapshot.revision;
      state.error = undefined;
      state.isOffline = false;
    } catch (error) {
      if (requestGeneration === generation) {
        state.error = error instanceof Error ? error : new Error(String(error));
        state.isOffline = true;
      }
    } finally {
      clearTimeout(timeout);
      inFlight = false;
      if (activeController === controller) activeController = null;
      if (requestGeneration === generation) emit();
      if (queued && !stopped) {
        queued = false;
        void run();
      }
    }
  };
  const load = async (): Promise<
    Snapshot & { lists?: Record<string, unknown> }
  > => {
    const cached = await input.loadCachedLists(pjcode);
    if (input.refreshOnEvents !== false)
      void Promise.resolve(input.saveLists(cached)).catch(() => undefined);
    state.lists = cached.tabs;
    state.revision = cached.revision;
    emit();
    Object.defineProperty(cached, 'lists', {
      value: state.lists,
      enumerable: false,
      configurable: true,
    });
    return cached;
  };
  const start = (): void => {
    if (!stopped) return;
    stopped = false;
    void load();
    if (input.refreshOnEvents !== false) {
      onlineHandler = () => void run();
      visibilityHandler = () => {
        if (document.visibilityState === 'visible') void run();
      };
      window.addEventListener('online', onlineHandler);
      document.addEventListener('visibilitychange', visibilityHandler);
    }
    if (input.enablePeriodicRefresh !== false) {
      timer = setInterval(() => void run(), 60000);
    }
  };
  const switchProject = (next: string): void => {
    if (next === pjcode) return;
    if (!inFlight) void run();
    generation++;
    activeController?.abort();
    inFlight = false;
    queued = false;
    pjcode = next;
    void load();
    if (!stopped) void run();
  };
  return {
    load,
    refresh: (): Promise<void> => run(),
    start,
    switchProject,
    stop: (): void => {
      stopped = true;
      generation++;
      activeController?.abort();
      if (timer !== null) clearInterval(timer);
      timer = null;
      if (onlineHandler !== null)
        window.removeEventListener('online', onlineHandler);
      if (visibilityHandler !== null)
        document.removeEventListener('visibilitychange', visibilityHandler);
      onlineHandler = null;
      visibilityHandler = null;
    },
  };
};
