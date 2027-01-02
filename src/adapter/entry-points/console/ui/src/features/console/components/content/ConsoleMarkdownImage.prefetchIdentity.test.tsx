import { fireEvent, render } from '@testing-library/react';
import { recordClientDiagnostic } from '../../lib/clientDiagnostics';
import {
  consoleImageFailureOf,
  sharedConsoleImagePrefetcher,
} from '../../lib/consoleImagePrefetch';
import { ConsoleMarkdownImage } from './ConsoleMarkdownImage';

jest.mock('../../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
}));

describe('ConsoleMarkdownImage prefetch failure identity', () => {
  const source = 'https://github.com/user-attachments/assets/identity';
  const itemUrl = 'https://github.com/example/repository/issues/1';
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('uses the prefetch proxy key for the production display failure lookup', async () => {
    jest.useFakeTimers();
    const fetchMock = jest
      .fn()
      .mockResolvedValue({ ok: false, status: 404 } as Response);
    global.fetch = fetchMock;

    sharedConsoleImagePrefetcher.enqueue(itemUrl, [`![image](${source})`]);
    await jest.advanceTimersByTimeAsync(0);

    const displaySrc = String(fetchMock.mock.calls[0]?.[0]);
    expect(displaySrc).toContain('/api/img?url=');
    expect(consoleImageFailureOf(displaySrc)).toEqual({
      cause: 'not_found',
      httpStatus: 404,
    });

    const { container } = render(
      <ConsoleMarkdownImage
        src={displaySrc}
        alt="image"
        width={null}
        height={null}
      />,
    );
    const image = container.querySelector('img') as HTMLImageElement;
    for (let failure = 0; failure < 5; failure += 1) {
      fireEvent.error(image);
    }

    expect(recordClientDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        cause: 'not_found',
        attempts: 5,
        online: true,
      }),
    );
    jest.clearAllTimers();
    jest.useRealTimers();
  });
});
