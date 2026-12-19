const imageUrl = (name: string): string =>
  `https://github.com/user-attachments/assets/${name}`;

jest.mock('./consoleRequestPriorityGate', () => ({
  sharedConsoleRequestPriorityGate: {
    tryStartBackground: () => () => undefined,
    onForegroundStart: () => () => undefined,
    onBackgroundMayStart: () => () => undefined,
  },
}));

describe('shared console image prefetcher stall recovery', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    global.fetch = jest.fn(() => new Promise<Response>(() => {}));
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('frees a slot after a never-settling request times out', async () => {
    jest.resetModules();
    const { sharedConsoleImagePrefetcher } =
      require('./consoleImagePrefetch') as typeof import('./consoleImagePrefetch');
    const fetchMock = global.fetch as jest.Mock;
    const sources = ['one', 'two', 'three', 'four'].map(imageUrl);

    sharedConsoleImagePrefetcher.enqueue('https://github.com/o/r/issues/1', [
      sources.map((source) => `![image](${source})`).join(' '),
    ]);
    await Promise.resolve();

    await jest.advanceTimersByTimeAsync(10 * 60 * 1000);

    expect(fetchMock.mock.calls.some(([url]) => url.includes('four'))).toBe(
      true,
    );
  });

  it('retries a failed request after the browser comes online', async () => {
    jest.resetModules();
    const { sharedConsoleImagePrefetcher } =
      require('./consoleImagePrefetch') as typeof import('./consoleImagePrefetch');
    const fetchMock = jest.fn();
    global.fetch = fetchMock;
    fetchMock
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ok: true, blob: async () => new Blob() });
    const source = imageUrl('offline-retry');

    sharedConsoleImagePrefetcher.enqueue('https://github.com/o/r/issues/1', [
      `![image](${source})`,
    ]);
    await jest.advanceTimersByTimeAsync(1000);
    window.dispatchEvent(new Event('online'));
    await jest.advanceTimersByTimeAsync(1000);

    expect(
      fetchMock.mock.calls.filter(([url]) => url.includes('offline-retry')),
    ).toHaveLength(2);
  });
});
