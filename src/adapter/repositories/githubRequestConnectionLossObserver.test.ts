import {
  githubRequestConnectionLossKyOptions,
  observeGithubRequestConnectionLoss,
  reportGithubRequestConnectionLost,
} from './githubRequestConnectionLossObserver';

describe('githubRequestConnectionLossObserver', () => {
  afterEach(() => jest.useRealTimers());

  it('returns no ky override outside an observation', () => {
    expect(githubRequestConnectionLossKyOptions()).toEqual({});
  });

  it('reports the attempt time and rethrows the same fetch rejection', async () => {
    jest.useFakeTimers();
    const error = new TypeError('network failure');
    const fetchMock = jest.fn().mockRejectedValue(error);
    const originalFetch = global.fetch;
    global.fetch = fetchMock;
    try {
      const onConnectionLost = jest.fn();
      const sentAt = Date.now();
      const result = observeGithubRequestConnectionLoss(
        onConnectionLost,
        async () => {
          const options = githubRequestConnectionLossKyOptions();
          await expect(options.fetch?.('https://example.test', {})).rejects.toBe(
            error,
          );
        },
      );
      await result;
      expect(onConnectionLost).toHaveBeenCalledWith(sentAt);
      expect(fetchMock).toHaveBeenCalledWith('https://example.test', {});
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('does not report a received response regardless of its status', async () => {
    const response = new Response(null, { status: 503 });
    const fetchMock = jest.fn().mockResolvedValue(response);
    const originalFetch = global.fetch;
    global.fetch = fetchMock;
    try {
      const onConnectionLost = jest.fn();
      await observeGithubRequestConnectionLoss(onConnectionLost, async () => {
        const options = githubRequestConnectionLossKyOptions();
        await expect(options.fetch?.('https://example.test')).resolves.toBe(
          response,
        );
      });
      expect(onConnectionLost).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('reports only the current observation context', () => {
    const outer = jest.fn();
    const inner = jest.fn();
    observeGithubRequestConnectionLoss(outer, () => {
      observeGithubRequestConnectionLoss(inner, () => {
        reportGithubRequestConnectionLost(123);
      });
      reportGithubRequestConnectionLost(456);
    });
    expect(inner).toHaveBeenCalledWith(123);
    expect(outer).toHaveBeenCalledWith(456);
  });
});
