import {
  LAST_OPENED_PROJECT_STORAGE_KEY,
  readConsoleStartUrlValue,
  readConsoleStartUrlValueWhileOffline,
  writeConsoleStartUrlValue,
} from './consoleStartUrlStorage';

describe('consoleStartUrlStorage', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    window.localStorage.clear();
  });

  it('reads back a written value', () => {
    writeConsoleStartUrlValue('start-url-key', 'acme');
    expect(readConsoleStartUrlValue('start-url-key')).toBe('acme');
  });

  it('reads null when nothing was written', () => {
    expect(readConsoleStartUrlValue('start-url-missing-key')).toBeNull();
  });

  it('logs and keeps going when the browser refuses a write', () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() =>
      writeConsoleStartUrlValue('start-url-key', 'acme'),
    ).not.toThrow();
    expect(warn).toHaveBeenCalledWith(
      'Writing start-url-key to local storage failed:',
      expect.any(Error),
    );
  });

  it('logs and reads null when the browser refuses a read', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(readConsoleStartUrlValue('start-url-key')).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      'Reading start-url-key from local storage failed:',
      expect.any(Error),
    );
  });
});

describe('readConsoleStartUrlValueWhileOffline', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    window.localStorage.clear();
  });

  it('reads the stored value only while the browser is offline', () => {
    window.localStorage.setItem(LAST_OPENED_PROJECT_STORAGE_KEY, 'acme');
    expect(
      readConsoleStartUrlValueWhileOffline(LAST_OPENED_PROJECT_STORAGE_KEY),
    ).toBeNull();

    jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    expect(
      readConsoleStartUrlValueWhileOffline(LAST_OPENED_PROJECT_STORAGE_KEY),
    ).toBe('acme');
  });
});
