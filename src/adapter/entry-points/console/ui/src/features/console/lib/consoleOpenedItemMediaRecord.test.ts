import { warmStoredPendingConsoleItemVideos } from './consoleItemDetailPrefetch';
import type { ConsoleOpenedItemMedia } from './consoleOpenedItemMediaPreview';
import { CONSOLE_OPENED_ITEM_MEDIA_STORAGE_KEY } from './consoleOpenedItemMediaPreview';
import {
  readConsoleOpenedItemMedia,
  recordConsoleOpenedItemMedia,
  warmConsoleOpenedItemMedia,
} from './consoleOpenedItemMediaRecord';
import { retainStoredVideo } from './consoleVideoPrefetch';

jest.mock('./consoleVideoPrefetch', () => ({ retainStoredVideo: jest.fn() }));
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

const video = (source: string, left = 12): ConsoleOpenedItemMedia => ({
  kind: 'video',
  source,
  left,
  top: 24,
  width: 320,
  height: 180,
});
const image = (source: string): ConsoleOpenedItemMedia => ({
  kind: 'image',
  source,
  left: 8,
  top: 16,
  width: 240,
  height: 120,
});

describe('console opened item media records', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('records and reads media with page location, rectangles, and kind', () => {
    const storage = new MemoryStorage();
    const record = {
      pageLocation: '/issues/42#comments',
      viewportWidth: 390,
      media: [video('/api/media?url=v'), image('/api/img?url=i')],
    };
    recordConsoleOpenedItemMedia(storage, record);
    expect(
      storage.getItem(CONSOLE_OPENED_ITEM_MEDIA_STORAGE_KEY),
    ).not.toBeNull();
    expect(readConsoleOpenedItemMedia(storage, record.pageLocation)).toEqual(
      record,
    );
    expect(readConsoleOpenedItemMedia(storage, '/issues/42')).toBeNull();
  });

  it('records and reads media with a visible inset', () => {
    const storage = new MemoryStorage();
    const record = {
      pageLocation: '/issues/42',
      viewportWidth: 390,
      media: [
        {
          ...video('/api/media?url=v'),
          visibleInset: { top: 1, right: 2, bottom: 3, left: 4 },
        },
      ],
    };
    recordConsoleOpenedItemMedia(storage, record);
    expect(readConsoleOpenedItemMedia(storage, record.pageLocation)).toEqual(
      record,
    );
  });

  it.each([
    ['top', Number.NaN],
    ['right', Number.POSITIVE_INFINITY],
    ['bottom', Number.NaN],
    ['left', Number.POSITIVE_INFINITY],
  ] as const)('rejects non-finite visible inset %s values', (key, value) => {
    const storage = new MemoryStorage();
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const media = {
      ...video('/api/media?url=v'),
      visibleInset: { top: 0, right: 0, bottom: 0, left: 0 },
    };
    media.visibleInset[key] = value;
    recordConsoleOpenedItemMedia(storage, {
      pageLocation: '/issues/42',
      viewportWidth: 390,
      media: [media],
    });
    expect(warning).toHaveBeenCalled();
    expect(storage.getItem(CONSOLE_OPENED_ITEM_MEDIA_STORAGE_KEY)).toBeNull();
  });

  it('keeps the 20 most recently recorded page locations', () => {
    const storage = new MemoryStorage();
    for (let index = 0; index < 21; index += 1)
      recordConsoleOpenedItemMedia(storage, {
        pageLocation: `/issues/${index}`,
        viewportWidth: 390,
        media: [video(`/api/media?url=${index}`)],
      });
    expect(readConsoleOpenedItemMedia(storage, '/issues/0')).toBeNull();
    expect(readConsoleOpenedItemMedia(storage, '/issues/20')).not.toBeNull();
  });

  it('moves a repeated page location to the newest position', () => {
    const storage = new MemoryStorage();
    for (let index = 0; index < 20; index += 1)
      recordConsoleOpenedItemMedia(storage, {
        pageLocation: `/issues/${index}`,
        viewportWidth: 390,
        media: [video(`/api/media?url=${index}`)],
      });
    recordConsoleOpenedItemMedia(storage, {
      pageLocation: '/issues/0',
      viewportWidth: 390,
      media: [image('/api/img?url=new')],
    });
    recordConsoleOpenedItemMedia(storage, {
      pageLocation: '/issues/20',
      viewportWidth: 390,
      media: [video('/api/media?url=20')],
    });
    expect(
      readConsoleOpenedItemMedia(storage, '/issues/0')?.media[0]?.source,
    ).toBe('/api/img?url=new');
    expect(readConsoleOpenedItemMedia(storage, '/issues/1')).toBeNull();
  });

  it('warns and does not throw when storage cannot be written', () => {
    const storage = new MemoryStorage();
    jest.spyOn(storage, 'setItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() =>
      recordConsoleOpenedItemMedia(storage, {
        pageLocation: '/issues/42',
        viewportWidth: 390,
        media: [video('/api/media?url=v')],
      }),
    ).not.toThrow();
    expect(warning).toHaveBeenCalled();
  });

  it('warns and returns null for unreadable stored data', () => {
    const storage = new MemoryStorage();
    storage.setItem(CONSOLE_OPENED_ITEM_MEDIA_STORAGE_KEY, '{');
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(readConsoleOpenedItemMedia(storage, '/issues/42')).toBeNull();
    expect(warning).toHaveBeenCalled();
  });

  it('warms the first recorded video and its pending item detail', async () => {
    const storage = new MemoryStorage();
    const itemUrl = 'https://github.com/example/repository/issues/42';
    const source = `/api/media?url=video&itemUrl=${encodeURIComponent(itemUrl)}`;
    recordConsoleOpenedItemMedia(storage, {
      pageLocation: '/issues/42',
      viewportWidth: 390,
      media: [video(source)],
    });
    jest.mocked(warmStoredPendingConsoleItemVideos).mockResolvedValue();
    warmConsoleOpenedItemMedia(storage, '/issues/42');
    await Promise.resolve();
    expect(retainStoredVideo).toHaveBeenCalledWith(source);
    expect(warmStoredPendingConsoleItemVideos).toHaveBeenCalledWith([itemUrl]);
  });

  it('warns when warming the pending item detail rejects', async () => {
    const storage = new MemoryStorage();
    const source =
      '/api/media?url=video&itemUrl=https%3A%2F%2Fexample.com%2F42';
    recordConsoleOpenedItemMedia(storage, {
      pageLocation: '/issues/42',
      viewportWidth: 390,
      media: [video(source)],
    });
    jest
      .mocked(warmStoredPendingConsoleItemVideos)
      .mockRejectedValue(new Error('prefetch failed'));
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    warmConsoleOpenedItemMedia(storage, '/issues/42');
    await Promise.resolve();
    await Promise.resolve();
    expect(warning).toHaveBeenCalled();
  });
});
