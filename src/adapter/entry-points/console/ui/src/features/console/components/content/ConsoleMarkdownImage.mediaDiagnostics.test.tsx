import { fireEvent, render, waitFor } from '@testing-library/react';
import { recordClientDiagnostic } from '../../lib/clientDiagnostics';
import { ConsoleMarkdownImage } from './ConsoleMarkdownImage';

jest.mock('../../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
}));

const proxySrc =
  '/api/img?url=https%3A%2F%2Fgithub.com%2Fuser-attachments%2Fassets%2Fdiagram-1&itemUrl=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fissues%2F1';

let storedCopy: Response | undefined;

describe('ConsoleMarkdownImage media diagnostics', () => {
  const recorded = recordClientDiagnostic as jest.Mock;

  beforeAll(() => {
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: {
        open: async () => ({ match: async () => storedCopy }),
      },
    });
  });

  afterEach(() => {
    recorded.mockReset();
    storedCopy = undefined;
  });

  it('records a media_shown event with a miss and the elapsed time when no stored copy exists', async () => {
    const { container } = render(
      <ConsoleMarkdownImage
        src={proxySrc}
        alt="diagram"
        width={null}
        height={null}
      />,
    );

    fireEvent.load(container.querySelector('img') as HTMLImageElement);

    await waitFor(() => {
      expect(recorded).toHaveBeenCalledTimes(1);
    });
    const [event] = recorded.mock.calls[0] as [Record<string, unknown>];
    expect(event).toEqual({
      type: 'media_shown',
      mediaKind: 'image',
      cacheHit: false,
      elapsedMs: expect.any(Number),
    });
    expect(event.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  it('records a media_shown event with a hit when the image copy is already stored', async () => {
    storedCopy = new Response('png');
    const { container } = render(
      <ConsoleMarkdownImage
        src={proxySrc}
        alt="diagram"
        width={null}
        height={null}
      />,
    );

    fireEvent.load(container.querySelector('img') as HTMLImageElement);

    await waitFor(() => {
      expect(recorded).toHaveBeenCalledTimes(1);
    });
    expect(recorded.mock.calls[0][0]).toMatchObject({
      type: 'media_shown',
      mediaKind: 'image',
      cacheHit: true,
    });
  });
});
