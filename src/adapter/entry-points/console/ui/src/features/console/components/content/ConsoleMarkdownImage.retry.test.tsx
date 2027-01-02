import { act, fireEvent, render, screen } from '@testing-library/react';
import { recordClientDiagnostic } from '../../lib/clientDiagnostics';
import { CLIENT_DIAGNOSTIC_MEDIA_LOAD_FAILURE_CAUSES } from '../../logic/clientDiagnosticsContract';
import { ConsoleMarkdownImage } from './ConsoleMarkdownImage';

jest.mock('../../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
}));

jest.mock('../../lib/consoleImagePrefetch', () => ({
  hasStoredImageCopy: jest.fn().mockResolvedValue(false),
  hasStoredImageCopySynchronously: jest.fn().mockReturnValue(false),
  consoleImageFailureOf: jest.fn().mockReturnValue({
    cause: 'not_found',
    httpStatus: 404,
  }),
}));

jest.mock('../../lib/consoleRequestPriorityGate', () => ({
  sharedConsoleRequestPriorityGate: {
    beginForegroundMedia: jest.fn(() => jest.fn()),
  },
}));

const renderImage = () =>
  render(
    <ConsoleMarkdownImage
      src="https://github.com/user-attachments/assets/image-1"
      alt="image"
      width={null}
      height={null}
    />,
  );

const image = (): HTMLImageElement => screen.getByAltText('image');

describe('ConsoleMarkdownImage retry display contract', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
  });

  it('does not show a structural read-failure message after the first error', () => {
    renderImage();

    fireEvent.error(image());

    expect(screen.queryByText(/読み込み失敗/)).not.toBeInTheDocument();
  });

  it('shows the read-failure message only after five reachable failures with the same cause', () => {
    const { consoleImageFailureOf } = jest.requireMock(
      '../../lib/consoleImagePrefetch',
    ) as { consoleImageFailureOf: jest.Mock };
    consoleImageFailureOf.mockReturnValue({
      cause: 'not_found',
      httpStatus: 404,
    });
    renderImage();

    for (let failure = 0; failure < 4; failure += 1) {
      fireEvent.error(image());
      expect(screen.queryByText(/読み込み失敗/)).not.toBeInTheDocument();
    }
    fireEvent.error(image());

    expect(screen.getByText(/読み込み失敗/)).toBeInTheDocument();
    expect(recordClientDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'media_load_failed',
        cause: CLIENT_DIAGNOSTIC_MEDIA_LOAD_FAILURE_CAUSES[0],
        attempts: 5,
        online: true,
      }),
    );
  });

  it('shows a waiting state instead of a failure for an offline error', () => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    renderImage();

    fireEvent.error(image());

    expect(screen.getByText('読み込み中')).toBeInTheDocument();
    expect(screen.queryByText(/読み込み失敗/)).not.toBeInTheDocument();
    expect(recordClientDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'media_load_failed',
        online: false,
        attempts: 0,
      }),
    );
  });

  it('does not count an offline error and retries when connectivity returns', () => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    const rendered = renderImage();
    const failedImage = image();

    fireEvent.error(failedImage);
    expect(recordClientDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        cause: 'network_unreachable',
        attempts: 0,
        online: false,
      }),
    );

    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    window.dispatchEvent(new Event('online'));

    expect(rendered.container.querySelector('img')).toHaveAttribute(
      'src',
      expect.stringContaining('attempt=1'),
    );
  });

  it('sends the cause, attempt count, and connectivity with a reachable failure', () => {
    const { consoleImageFailureOf } = jest.requireMock(
      '../../lib/consoleImagePrefetch',
    ) as { consoleImageFailureOf: jest.Mock };
    consoleImageFailureOf.mockReturnValue({
      cause: 'not_found',
      httpStatus: 404,
    });
    renderImage();

    for (let failure = 0; failure < 5; failure += 1) {
      fireEvent.error(image());
    }

    expect(recordClientDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'media_load_failed',
        cause: 'not_found',
        attempts: 5,
        online: true,
      }),
    );
  });

  it('keeps retryable upstream failures out of the read-failed state', () => {
    const { consoleImageFailureOf } = jest.requireMock(
      '../../lib/consoleImagePrefetch',
    ) as { consoleImageFailureOf: jest.Mock };
    consoleImageFailureOf.mockReturnValue({
      cause: 'upstream_error',
      httpStatus: 502,
    });
    renderImage();

    for (let failure = 0; failure < 5; failure += 1) {
      fireEvent.error(image());
    }

    expect(screen.queryByText(/読み込み失敗/)).not.toBeInTheDocument();
    expect(recordClientDiagnostic).not.toHaveBeenCalledWith(
      expect.objectContaining({ online: true }),
    );
  });

  it('does not classify an unknown failure as a structural image failure', () => {
    const { consoleImageFailureOf } = jest.requireMock(
      '../../lib/consoleImagePrefetch',
    ) as { consoleImageFailureOf: jest.Mock };
    consoleImageFailureOf.mockReturnValue(undefined);
    renderImage();

    for (let failure = 0; failure < 5; failure += 1) {
      fireEvent.error(image());
    }

    expect(screen.queryByText(/読み込み失敗/)).not.toBeInTheDocument();
  });

  it.each([
    { cause: 'client_error', httpStatus: 400 },
    { cause: null, httpStatus: undefined },
  ] as const)(
    '$cause shows read-failed after ten minutes of failures',
    ({ cause, httpStatus }) => {
      jest.useFakeTimers();
      const { consoleImageFailureOf } = jest.requireMock(
        '../../lib/consoleImagePrefetch',
      ) as { consoleImageFailureOf: jest.Mock };
      consoleImageFailureOf.mockReturnValue({ cause, httpStatus });
      renderImage();

      for (let failure = 0; failure < 5; failure += 1) {
        fireEvent.error(image());
      }
      expect(screen.queryByText(/読み込み失敗/)).not.toBeInTheDocument();

      act(() => {
        jest.advanceTimersByTime(10 * 60 * 1000);
      });
      fireEvent.error(image());

      expect(screen.getByText(/読み込み失敗/)).toBeInTheDocument();
      expect(recordClientDiagnostic).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'media_load_failed',
          cause: cause ?? 'client_error',
          online: true,
        }),
      );
      jest.useRealTimers();
    },
  );

  it.each(['client_error', null] as const)(
    '%s does not show read-failed before ten minutes',
    (cause) => {
      jest.useFakeTimers();
      const { consoleImageFailureOf } = jest.requireMock(
        '../../lib/consoleImagePrefetch',
      ) as { consoleImageFailureOf: jest.Mock };
      consoleImageFailureOf.mockReturnValue({ cause, httpStatus: 400 });
      renderImage();

      for (let failure = 0; failure < 5; failure += 1) {
        fireEvent.error(image());
      }

      expect(screen.queryByText(/読み込み失敗/)).not.toBeInTheDocument();
      expect(recordClientDiagnostic).not.toHaveBeenCalledWith(
        expect.objectContaining({ online: true }),
      );
      jest.useRealTimers();
    },
  );

  it('looks up the failure using the base proxy URL while retrying display URLs', () => {
    const { consoleImageFailureOf } = jest.requireMock(
      '../../lib/consoleImagePrefetch',
    ) as { consoleImageFailureOf: jest.Mock };
    renderImage();

    jest.useFakeTimers();
    fireEvent.error(image());
    expect(image().src).not.toContain('attempt=');
    act(() => {
      jest.advanceTimersByTime(999);
    });
    expect(image().src).not.toContain('attempt=');
    act(() => {
      jest.advanceTimersByTime(1);
    });

    expect(consoleImageFailureOf).toHaveBeenCalledWith(
      'https://github.com/user-attachments/assets/image-1',
    );
    expect(image().src).toContain('attempt=');
    jest.useRealTimers();
  });

  it('replaces the failure state with the image after a later success', () => {
    renderImage();
    fireEvent.error(image());
    fireEvent.load(image());

    expect(screen.queryByText(/読み込み失敗/)).not.toBeInTheDocument();
    expect(image()).not.toHaveAttribute('hidden');
  });
});
