import { CONSOLE_VERSION_STORAGE_KEY } from './consoleVersionPreference';
import {
  navigatePush,
  navigateReplaceState,
  writeV1HistoryEntry,
} from './navigation';

describe('navigatePush', () => {
  it('uses history.pushState instead of location.assign', () => {
    const pushState = jest.spyOn(window.history, 'pushState');
    navigatePush('/projects/acme');
    expect(pushState).toHaveBeenCalledWith({}, '', '/projects/acme');
    pushState.mockRestore();
  });

  it('dispatches a popstate event after updating the URL', () => {
    const received: Event[] = [];
    const listener = (e: Event): void => {
      received.push(e);
    };
    window.addEventListener('popstate', listener);
    navigatePush('/projects/acme');
    window.removeEventListener('popstate', listener);
    expect(received).toHaveLength(1);
  });
});

describe('navigateReplaceState', () => {
  it('uses history.replaceState instead of location.replace', () => {
    const replaceState = jest.spyOn(window.history, 'replaceState');
    navigateReplaceState('/projects/acme');
    expect(replaceState).toHaveBeenCalledWith({}, '', '/projects/acme');
    replaceState.mockRestore();
  });

  it('dispatches a popstate event after updating the URL', () => {
    const received: Event[] = [];
    const listener = (e: Event): void => {
      received.push(e);
    };
    window.addEventListener('popstate', listener);
    navigateReplaceState('/projects/acme');
    window.removeEventListener('popstate', listener);
    expect(received).toHaveLength(1);
  });
});

const historyWriteCases = [
  {
    storedValue: null,
    method: 'push' as const,
    url: '/projects/acme/prs',
    historyMethod: 'pushState' as const,
  },
  {
    storedValue: 'v1',
    method: 'replace' as const,
    url: '/projects/acme/queued?x=1',
    historyMethod: 'replaceState' as const,
  },
];

describe('writeV1HistoryEntry', () => {
  let storedEntries: [string, string][];

  beforeEach(() => {
    storedEntries = Object.entries(window.localStorage);
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
    for (const [key, value] of storedEntries)
      window.localStorage.setItem(key, value);
    jest.restoreAllMocks();
  });

  it.each(historyWriteCases)(
    'writes $method history for $url without dispatching popstate',
    ({ storedValue, method, url, historyMethod }) => {
      if (storedValue !== null)
        window.localStorage.setItem(CONSOLE_VERSION_STORAGE_KEY, storedValue);
      const historyWrite = jest
        .spyOn(window.history, historyMethod)
        .mockImplementation(() => undefined);
      let popstateCount = 0;
      window.addEventListener('popstate', () => {
        popstateCount += 1;
      });

      writeV1HistoryEntry(method, url);

      expect(historyWrite).toHaveBeenCalledTimes(1);
      expect(historyWrite).toHaveBeenCalledWith({}, '', url);
      expect(popstateCount).toBe(0);
    },
  );

  it('does not write history or dispatch popstate for a V2 redirect plan', () => {
    window.localStorage.setItem(CONSOLE_VERSION_STORAGE_KEY, 'v2');
    const pushState = jest
      .spyOn(window.history, 'pushState')
      .mockImplementation(() => undefined);
    const replaceState = jest
      .spyOn(window.history, 'replaceState')
      .mockImplementation(() => undefined);
    let popstateCount = 0;
    window.addEventListener('popstate', () => {
      popstateCount += 1;
    });

    writeV1HistoryEntry('push', '/projects/acme/prs');

    expect(pushState).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
    expect(popstateCount).toBe(0);
  });
});
