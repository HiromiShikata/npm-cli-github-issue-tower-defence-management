import { resetAttachmentKindCacheForTests } from '../hooks/useAttachmentKinds';
import {
  CONSOLE_PREFETCH_ABORT_MESSAGE_TYPE,
  CONSOLE_PREFETCH_ID_HEADER,
  fetchConsolePrefetch,
} from './consolePrefetchAbort';
import {
  type ConsoleRequestPriorityGate,
  createConsoleRequestPriorityGate,
} from './consoleRequestPriorityGate';
import {
  type ConsoleMediaFetch,
  prefetchAttachmentVideos,
} from './consoleVideoPrefetch';

const itemUrl = 'https://github.com/owner/repo/issues/1';
const videoSource = 'https://github.com/user-attachments/assets/clip-1';

const attachmentKindResponse = (): Response =>
  ({
    ok: true,
    status: 200,
    json: async () => ({ kind: 'video' }),
  }) as unknown as Response;

const videoPrefetch = prefetchAttachmentVideos as unknown as (
  itemUrl: string,
  sources: readonly string[],
  fetchUrl: ConsoleMediaFetch,
  gate: ConsoleRequestPriorityGate,
) => Promise<void>;

describe('fetchConsolePrefetch', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  it('sends a unique id header and forwards aborts to the service worker', async () => {
    const postMessage = jest.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { controller: { postMessage } },
    });
    const response = {
      ok: true,
      blob: jest.fn(),
    } as unknown as Response;
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    const abortController = new AbortController();

    await fetchConsolePrefetch('/api/img?url=fixture', abortController.signal);
    const fetchCall = jest.mocked(globalThis.fetch).mock.calls[0];
    const requestInit = fetchCall?.[1] as RequestInit;
    const id = new Headers(requestInit.headers).get(CONSOLE_PREFETCH_ID_HEADER);

    expect(id).toEqual(expect.any(String));
    abortController.abort();

    expect(postMessage).toHaveBeenCalledWith({
      type: CONSOLE_PREFETCH_ABORT_MESSAGE_TYPE,
      id,
    });
  });

  it('does not require a service worker controller when the signal aborts', async () => {
    const response = { ok: true } as unknown as Response;
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    const abortController = new AbortController();

    await fetchConsolePrefetch(
      '/api/media?url=fixture',
      abortController.signal,
    );

    expect(() => abortController.abort()).not.toThrow();
  });
});

describe('video prefetch response consumption', () => {
  afterEach(() => {
    resetAttachmentKindCacheForTests();
  });

  it('keeps its gate slot until the complete response body is read', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    let resolveBody: (() => void) | undefined;
    const bodyRead = new Promise<void>((resolve) => {
      resolveBody = resolve;
    });
    const cancel = jest.fn();
    const read = jest.fn(async () => {
      await bodyRead;
      return { done: true, value: undefined };
    });
    const getReader = jest.fn(() => ({ read, cancel }));
    const mediaResponse = {
      ok: true,
      status: 200,
      headers: { get: () => null },
      body: { getReader, cancel },
    } as unknown as Response;
    const mediaFetch = jest.fn(async (url: string) => {
      if (url.startsWith('/api/attachment-kind'))
        return attachmentKindResponse();
      return mediaResponse;
    });

    const prefetchPromise = videoPrefetch(
      itemUrl,
      [videoSource],
      mediaFetch,
      gate,
    );
    for (
      let attempt = 0;
      attempt < 10 && read.mock.calls.length === 0;
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    expect(read).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    expect(gate.tryStartBackground('speculative', 'detail')).toBeNull();

    resolveBody?.();
    await prefetchPromise;

    expect(gate.tryStartBackground('speculative', 'detail')).not.toBeNull();
  });
});
