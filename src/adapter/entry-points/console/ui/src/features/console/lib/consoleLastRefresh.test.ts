import {
  readConsoleLastRefreshAt,
  writeConsoleLastRefreshAt,
} from './consoleLastRefresh';

describe('console last refresh time', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns null before any refresh is recorded', () => {
    expect(readConsoleLastRefreshAt('acme')).toBeNull();
  });

  it('keeps the recorded time per project', () => {
    writeConsoleLastRefreshAt('acme', 1000);
    writeConsoleLastRefreshAt('beta', 2000);

    expect({
      acme: readConsoleLastRefreshAt('acme'),
      beta: readConsoleLastRefreshAt('beta'),
    }).toEqual({ acme: 1000, beta: 2000 });
  });

  it('returns null for an unreadable stored value', () => {
    localStorage.setItem('console-last-refresh-at:acme', 'not-a-number');

    expect(readConsoleLastRefreshAt('acme')).toBeNull();
  });

  it('reports a storage failure and returns null', () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const getItem = jest
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('denied');
      });

    expect(readConsoleLastRefreshAt('acme')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    getItem.mockRestore();
    warn.mockRestore();
  });
});
