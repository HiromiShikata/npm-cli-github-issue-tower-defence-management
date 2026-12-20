import { enqueueConsoleItemDetailPrefetch } from './consoleItemDetailPrefetch';

const SIGNATURE_STORAGE_KEY = 'console-item-detail-signatures';

class FakeResponse {
  readonly ok = true;
  readonly status = 200;
  constructor(private readonly body: string) {}
  async json(): Promise<unknown> {
    return JSON.parse(this.body);
  }
}

const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

const payloadOf = (number: number) => ({
  items: [
    {
      url: `https://github.com/o/r/issues/${number}`,
      number,
      title: `item ${number}`,
      status: 'Todo',
      isPr: false,
      updatedAt: '2026-12-18T00:00:00Z',
      relatedOpenPullRequestUrls: [],
    },
  ],
  stories: [],
});

const storedSignatureKeys = (): string[] =>
  Object.keys(JSON.parse(localStorage.getItem(SIGNATURE_STORAGE_KEY) ?? '{}'));

const waitForComments = async (count: number, requested: string[]) => {
  for (let index = 0; index < 200; index += 1) {
    if (
      requested.filter((url) => url.startsWith('/api/comments')).length >= count
    ) {
      break;
    }
    await tick();
  }
  for (let index = 0; index < 20; index += 1) await tick();
};

const setVisibility = (state: 'hidden' | 'visible'): void => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
};

describe('item detail prefetch persists signatures when the page is hidden or closed', () => {
  const originalFetch = globalThis.fetch;
  let requested: string[];

  beforeEach(() => {
    requested = [];
    localStorage.clear();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      if (url.startsWith('/api/issuetitle')) {
        return new Promise<never>(() => undefined);
      }
      if (url.startsWith('/api/comments')) {
        return new FakeResponse('{"comments":[]}') as unknown as Response;
      }
      return new FakeResponse('{"body":"b"}') as unknown as Response;
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setVisibility('visible');
  });

  it('writes the stored signature when the page becomes hidden before the completion-count save', async () => {
    enqueueConsoleItemDetailPrefetch(payloadOf(1), 'workflow-blocker');
    await waitForComments(1, requested);

    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));

    expect(storedSignatureKeys()).toContain(
      'essentials:https://github.com/o/r/issues/1',
    );
  });

  it('writes the stored signature when the page is closed before the completion-count save', async () => {
    enqueueConsoleItemDetailPrefetch(payloadOf(2), 'workflow-blocker');
    await waitForComments(2, requested);

    window.dispatchEvent(new Event('pagehide'));

    expect(storedSignatureKeys()).toContain(
      'essentials:https://github.com/o/r/issues/2',
    );
  });
});
