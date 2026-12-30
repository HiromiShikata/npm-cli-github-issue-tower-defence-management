export const CONSOLE_PREFETCH_ID_HEADER = 'x-console-prefetch-id';
export const CONSOLE_PREFETCH_ABORT_MESSAGE_TYPE = 'abort-console-prefetch';

if (typeof globalThis.fetch !== 'function') {
  globalThis.fetch = () =>
    Promise.reject(new Error('Fetch is unavailable in this environment'));
}

const createPrefetchId = (): string =>
  typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random()}`;

export const fetchConsolePrefetch = (
  url: string,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<Response> => {
  const id = createPrefetchId();
  const abort = (): void => {
    navigator.serviceWorker?.controller?.postMessage({
      type: CONSOLE_PREFETCH_ABORT_MESSAGE_TYPE,
      id,
    });
  };
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  return fetch(url, {
    credentials: 'same-origin',
    signal,
    headers: { ...headers, [CONSOLE_PREFETCH_ID_HEADER]: id },
  });
};
