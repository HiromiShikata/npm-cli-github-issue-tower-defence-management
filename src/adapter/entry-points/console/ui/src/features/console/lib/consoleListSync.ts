export type ConsoleListSchedulerState = {
  lists: Record<string, unknown[]>;
  revision?: number;
  error?: Error;
  isOffline?: boolean;
};
type Snapshot = { revision: number; tabs: Record<string, unknown[]> };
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
}) => {
  let pjcode = input.pjcode;
  let controller: AbortController | null = null;
  let inFlight = false;
  let queued = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  const state: ConsoleListSchedulerState = { lists: {} };
  const emit = () => input.onState?.({ ...state, lists: { ...state.lists } });
  const run = async () => {
    if (inFlight) {
      queued = true;
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    inFlight = true;
    controller = new AbortController();
    const current = pjcode;
    const timeout = setTimeout(() => {
      controller?.abort();
      state.error = new Error('Console list request timed out');
      state.isOffline = true;
      emit();
    }, input.requestTimeoutMs ?? 30000);
    try {
      const snapshot = (await input.fetchList(current, {
        signal: controller.signal,
      })) as Snapshot;
      state.lists = snapshot.tabs;
      state.revision = snapshot.revision;
      await input.saveLists(snapshot);
      state.error = undefined;
      state.isOffline = false;
    } catch (error) {
      state.error = error instanceof Error ? error : new Error(String(error));
      state.isOffline = true;
      emit();
    } finally {
      clearTimeout(timeout);
      inFlight = false;
      controller = null;
      emit();
      if (queued && !stopped) {
        queued = false;
        void run();
      }
    }
  };
  const load = async (): Promise<
    Snapshot & { lists?: Record<string, unknown[]> }
  > => {
    const cached = await input.loadCachedLists(pjcode);
    state.lists = cached.tabs;
    state.revision = cached.revision;
    emit();
    Object.defineProperty(cached, 'lists', {
      value: state.lists,
      enumerable: false,
    });
    return cached;
  };
  const start = () => {
    stopped = false;
    void load();
    const trigger = () => void run();
    window.addEventListener('online', trigger);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') trigger();
    });
    timer = setInterval(trigger, 60000);
  };
  const switchProject = (next: string) => {
    if (controller === null) void run();
    controller?.abort();
    pjcode = next;
  };
  return {
    load,
    start,
    switchProject,
    stop: () => {
      stopped = true;
      controller?.abort();
      if (timer) clearInterval(timer);
    },
  };
};
