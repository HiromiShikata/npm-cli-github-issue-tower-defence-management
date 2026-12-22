import {
  CONSOLE_SERVER_REACHABLE_EVENT,
  ConsoleNetworkError,
  readJsonWithLocalCopy,
} from './consoleApi';

const URL_KEY = '/api/comments?url=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fissues%2F1';

const installFakeCaches = (): void => {
  const entries = new Map<string, unknown>();
  const cache = {
    match: async (url: string) => {
      const payload = entries.get(url);
      return payload === undefined
        ? undefined
        : { json: async () => payload };
    },
  };
  entries.set(URL_KEY, { comments: ['stored'] });
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { open: async () => cache },
  });
};

const removeFakeCaches = (): void => {
  Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
};

describe('readJsonWithLocalCopy server reachable event', () => {
  let eventListener: jest.Mock;

  beforeEach(() => {
    eventListener = jest.fn();
    window.addEventListener(CONSOLE_SERVER_REACHABLE_EVENT, eventListener);
  });

  afterEach(() => {
    window.removeEventListener(CONSOLE_SERVER_REACHABLE_EVENT, eventListener);
    removeFakeCaches();
    jest.restoreAllMocks();
  });

  it('records the request start time before an awaited network read', async () => {
    let currentTime = 100;
    jest.spyOn(performance, 'now').mockImplementation(() => currentTime);

    await readJsonWithLocalCopy(URL_KEY, async () => {
      currentTime += 25;
      return { comments: ['fresh'] };
    });

    expect(eventListener).toHaveBeenCalledTimes(1);
    expect(
      (eventListener.mock.calls[0][0] as CustomEvent).detail,
    ).toEqual({ requestStartedAt: 100 });
  });

  it('does not announce server reachability when serving a stored copy', async () => {
    installFakeCaches();

    await expect(
      readJsonWithLocalCopy(URL_KEY, () =>
        Promise.reject(new ConsoleNetworkError('Failed to fetch')),
      ),
    ).resolves.toEqual({ comments: ['stored'] });

    expect(eventListener).not.toHaveBeenCalled();
  });
});
