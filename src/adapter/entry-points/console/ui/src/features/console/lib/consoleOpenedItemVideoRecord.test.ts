import { warmStoredPendingConsoleItemVideos } from './consoleItemDetailPrefetch';
import {
  readConsoleOpenedItemVideo,
  recordConsoleOpenedItemVideo,
  warmConsoleOpenedItemVideo,
} from './consoleOpenedItemVideoRecord';
import { retainStoredVideo } from './consoleVideoPrefetch';

jest.mock('./consoleVideoPrefetch', () => ({
  retainStoredVideo: jest.fn(),
}));
jest.mock('./consoleItemDetailPrefetch', () => ({
  warmStoredPendingConsoleItemVideos: jest.fn(),
}));

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

describe('console opened item video records', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('records and reads a source for a pathname and hash', () => {
    const storage = new MemoryStorage();

    recordConsoleOpenedItemVideo(
      storage,
      '/issues/42#comments',
      '/api/media?url=video',
    );

    expect(readConsoleOpenedItemVideo(storage, '/issues/42#comments')).toBe(
      '/api/media?url=video',
    );
    expect(readConsoleOpenedItemVideo(storage, '/issues/42')).toBeNull();
  });

  it('keeps the 20 most recently recorded page locations', () => {
    const storage = new MemoryStorage();

    for (let index = 0; index < 20; index += 1) {
      recordConsoleOpenedItemVideo(
        storage,
        `/issues/${index}`,
        `/api/media?url=video-${index}`,
      );
    }
    recordConsoleOpenedItemVideo(
      storage,
      '/issues/0',
      '/api/media?url=updated',
    );
    recordConsoleOpenedItemVideo(
      storage,
      '/issues/20',
      '/api/media?url=video-20',
    );

    expect(readConsoleOpenedItemVideo(storage, '/issues/0')).toBe(
      '/api/media?url=updated',
    );
    expect(readConsoleOpenedItemVideo(storage, '/issues/1')).toBeNull();
    expect(readConsoleOpenedItemVideo(storage, '/issues/20')).toBe(
      '/api/media?url=video-20',
    );
  });

  it('warns and does not throw when storage cannot be written', () => {
    const storage = new MemoryStorage();
    jest.spyOn(storage, 'setItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});

    expect(() =>
      recordConsoleOpenedItemVideo(
        storage,
        '/issues/42',
        '/api/media?url=video',
      ),
    ).not.toThrow();
    expect(warning).toHaveBeenCalled();
  });

  it('warns and returns null for unreadable stored data', () => {
    const storage = new MemoryStorage();
    recordConsoleOpenedItemVideo(storage, '/issues/42', '/api/media?url=video');
    const storageKey = storage.key(0);
    expect(storageKey).not.toBeNull();
    storage.setItem(storageKey as string, '{');
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});

    expect(readConsoleOpenedItemVideo(storage, '/issues/42')).toBeNull();
    expect(warning).toHaveBeenCalled();
  });

  it('warms the recorded video and its pending item detail', async () => {
    const storage = new MemoryStorage();
    const itemUrl = 'https://github.com/example/repository/issues/42';
    const source = `/api/media?url=video&itemUrl=${encodeURIComponent(itemUrl)}`;
    recordConsoleOpenedItemVideo(storage, '/issues/42', source);
    jest.mocked(warmStoredPendingConsoleItemVideos).mockResolvedValue();

    warmConsoleOpenedItemVideo(storage, '/issues/42');
    await Promise.resolve();

    expect(retainStoredVideo).toHaveBeenCalledWith(source);
    expect(warmStoredPendingConsoleItemVideos).toHaveBeenCalledWith([itemUrl]);
  });

  it('warns when warming the pending item detail rejects', async () => {
    const storage = new MemoryStorage();
    const source =
      '/api/media?url=video&itemUrl=https%3A%2F%2Fexample.com%2F42';
    recordConsoleOpenedItemVideo(storage, '/issues/42', source);
    jest
      .mocked(warmStoredPendingConsoleItemVideos)
      .mockRejectedValue(new Error('prefetch failed'));
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});

    warmConsoleOpenedItemVideo(storage, '/issues/42');
    await Promise.resolve();
    await Promise.resolve();

    expect(warning).toHaveBeenCalled();
  });
});
