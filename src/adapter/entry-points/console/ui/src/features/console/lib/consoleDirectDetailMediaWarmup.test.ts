import {
  prepareStoredDirectDetail,
  rememberConsoleDirectDetailMedia,
} from './consoleDirectDetailMediaWarmup';

const readCachedAttachmentKind = jest.fn();
const retainStoredVideo = jest.fn();
const seedConsoleItemDetailMemory = jest.fn();
const rememberStoredConsoleLists = jest.fn();
const readStoredConsoleLists = jest.fn();
const readItemBody = jest.fn();
const readComments = jest.fn();

jest.mock('../hooks/useAttachmentKinds', () => ({
  readCachedAttachmentKind: (...args: unknown[]) =>
    readCachedAttachmentKind(...args),
}));

jest.mock('./consoleVideoPrefetch', () => ({
  retainStoredVideo: (...args: unknown[]) => retainStoredVideo(...args),
}));

jest.mock('./consoleItemDetailMemory', () => ({
  seedConsoleItemDetailMemory: (...args: unknown[]) =>
    seedConsoleItemDetailMemory(...args),
}));

jest.mock('./consoleStoredListsMemory', () => ({
  rememberStoredConsoleLists: (...args: unknown[]) =>
    rememberStoredConsoleLists(...args),
}));

jest.mock('./consoleDeviceStore', () => ({
  readStoredConsoleLists: (...args: unknown[]) =>
    readStoredConsoleLists(...args),
}));

jest.mock('./consoleApi', () => ({
  createConsoleLocalCopyReaders: () => ({ readItemBody, readComments }),
}));

const storageKey = 'console-direct-detail-video-urls';
const itemUrl = 'https://github.com/acme/project/issues/42';
const originalStorage = window.localStorage;

const readRecords = (): unknown =>
  JSON.parse(localStorage.getItem(storageKey) ?? 'null');

describe('console direct detail media warmup', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: originalStorage,
    });
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: originalStorage,
    });
    localStorage.clear();
    readCachedAttachmentKind.mockReset();
    retainStoredVideo.mockReset();
    seedConsoleItemDetailMemory.mockReset();
    rememberStoredConsoleLists.mockReset();
    readStoredConsoleLists.mockReset();
    readItemBody.mockReset();
    readComments.mockReset();
    window.history.replaceState({}, '', '/projects/acme/console#item/item-1');
  });

  afterEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: originalStorage,
    });
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: originalStorage,
    });
    jest.restoreAllMocks();
  });

  it('keeps only provided or stored video attachments, newest first, with both limits', () => {
    const videoSources = Array.from(
      { length: 9 },
      (_, index) => `https://github.com/user-attachments/assets/video-${index}`,
    );
    const imageSource =
      'https://github.com/user-attachments/assets/image-source';
    const attachmentKinds = new Map<string, 'video' | 'image'>([
      ...videoSources.map((source) => [source, 'video'] as const),
      [imageSource, 'image'],
    ]);
    readCachedAttachmentKind.mockImplementation(
      (_url: string, source: string) =>
        source === videoSources[1] ? 'video' : undefined,
    );

    for (let index = 0; index < 9; index += 1) {
      rememberConsoleDirectDetailMedia(
        `item-${index}`,
        itemUrl,
        [videoSources[index] as string],
        attachmentKinds,
      );
    }
    rememberConsoleDirectDetailMedia(
      'item-9',
      itemUrl,
      [...videoSources, imageSource],
      attachmentKinds,
    );

    const records = readRecords() as Array<{
      itemKey: string;
      proxyUrls: string[];
    }>;
    expect(records).toHaveLength(8);
    expect(records.map((record) => record.itemKey)).toEqual([
      'item-9',
      'item-8',
      'item-7',
      'item-6',
      'item-5',
      'item-4',
      'item-3',
      'item-2',
    ]);
    expect(records[0]?.proxyUrls).toHaveLength(8);
    expect(records[0]?.proxyUrls).not.toContain(
      '/api/media?url=https%3A%2F%2Fgithub.com%2Fuser-attachments%2Fassets%2Fimage-source',
    );
  });

  it('does not create a record for an item without a video', () => {
    rememberConsoleDirectDetailMedia(
      'item-without-video',
      itemUrl,
      ['https://github.com/user-attachments/assets/image-only'],
      new Map([
        ['https://github.com/user-attachments/assets/image-only', 'image'],
      ]),
    );

    expect(localStorage.getItem(storageKey)).toBeNull();
  });

  it('warns and does not throw when localStorage cannot be written', () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    readCachedAttachmentKind.mockReturnValue('video');
    const originalStorage = window.localStorage;
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: originalStorage.getItem.bind(originalStorage),
        clear: originalStorage.clear.bind(originalStorage),
        setItem: jest.fn(() => {
          throw new Error('storage unavailable');
        }),
      },
    });
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: window.localStorage,
    });

    expect(() =>
      rememberConsoleDirectDetailMedia(
        'item-1',
        itemUrl,
        ['https://github.com/user-attachments/assets/video-1'],
        new Map([
          ['https://github.com/user-attachments/assets/video-1', 'video'],
        ]),
      ),
    ).not.toThrow();
    expect(warn).toHaveBeenCalledWith(
      'Failed to write stored direct detail media:',
      expect.any(Error),
    );
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: originalStorage,
    });
    warn.mockRestore();
  });

  it.each([
    ['', '/projects/acme/console#item/item-1'],
    ['#item/missing', '/projects/acme/console#item/item-1'],
    ['#item/item-1', '/console#item/item-1'],
  ])(
    'returns null when stored detail preparation cannot start',
    (hash, path) => {
      localStorage.setItem(
        storageKey,
        JSON.stringify([
          { itemKey: 'item-1', itemUrl, proxyUrls: ['/api/media/video'] },
        ]),
      );
      window.history.replaceState({}, '', `${path.split('#')[0]}${hash}`);

      expect(prepareStoredDirectDetail()).toBeNull();
    },
  );

  it('retains videos and resolves only after the stored detail and lists are loaded', async () => {
    localStorage.setItem(
      storageKey,
      JSON.stringify([
        { itemKey: 'item-1', itemUrl, proxyUrls: ['/api/media/video'] },
      ]),
    );
    let resolveBody: (value: string) => void = () => undefined;
    let resolveComments: (value: []) => void = () => undefined;
    let resolveLists: (value: {
      pjcode: string;
      revision: number;
      tabs: Record<string, never>;
    }) => void = () => undefined;
    readItemBody.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveBody = resolve;
        }),
    );
    readComments.mockImplementation(
      () =>
        new Promise<[]>((resolve) => {
          resolveComments = resolve;
        }),
    );
    readStoredConsoleLists.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLists = resolve;
        }),
    );

    const preparation = prepareStoredDirectDetail();
    expect(preparation).not.toBeNull();
    expect(retainStoredVideo).toHaveBeenCalledWith('/api/media/video');
    let settled = false;
    void preparation?.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    resolveBody('body');
    resolveComments([]);
    resolveLists({ pjcode: 'acme', revision: 3, tabs: {} });
    await preparation;

    expect(seedConsoleItemDetailMemory).toHaveBeenCalledWith(
      itemUrl,
      'body',
      [],
    );
    expect(rememberStoredConsoleLists).toHaveBeenCalledWith({
      pjcode: 'acme',
      revision: 3,
      tabs: {},
    });
  });

  it('warns without rejecting when a stored detail read fails', async () => {
    localStorage.setItem(
      storageKey,
      JSON.stringify([{ itemKey: 'item-1', itemUrl, proxyUrls: [] }]),
    );
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    readItemBody.mockRejectedValue(new Error('body read failed'));
    readComments.mockResolvedValue([]);
    readStoredConsoleLists.mockRejectedValue(new Error('lists read failed'));

    await expect(prepareStoredDirectDetail()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
