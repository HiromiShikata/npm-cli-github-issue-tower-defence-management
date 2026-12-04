import { act, renderHook } from '@testing-library/react';
import { publishConsoleCreatedTaskUrl } from '../logic/consoleCreatedTaskUrl';
import { useConsoleCreatedTaskUrls } from './useConsoleCreatedTaskUrls';

describe('useConsoleCreatedTaskUrls', () => {
  it('keeps published URLs in order, deduplicates them, dismisses them, and unsubscribes on unmount', () => {
    const view = renderHook(() => useConsoleCreatedTaskUrls());
    const firstUrl = 'https://github.com/acme/portal/issues/42';
    const secondUrl = 'https://github.com/acme/portal/issues/43';

    act(() => {
      publishConsoleCreatedTaskUrl(firstUrl);
      publishConsoleCreatedTaskUrl(secondUrl);
      publishConsoleCreatedTaskUrl(firstUrl);
    });

    expect(view.result.current.createdTaskUrls).toEqual([firstUrl, secondUrl]);

    act(() => view.result.current.dismissCreatedTaskUrl(firstUrl));
    expect(view.result.current.createdTaskUrls).toEqual([secondUrl]);

    view.unmount();
    act(() =>
      publishConsoleCreatedTaskUrl('https://github.com/acme/portal/issues/44'),
    );
    expect(view.result.current.createdTaskUrls).toEqual([secondUrl]);
  });

  describe('auto-dismiss after 10 seconds', () => {
    const firstUrl = 'https://github.com/acme/portal/issues/42';
    const secondUrl = 'https://github.com/acme/portal/issues/43';

    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    const expiryCases: readonly {
      elapsedMs: number;
      expectedUrls: readonly string[];
    }[] = [
      { elapsedMs: 9999, expectedUrls: [firstUrl] },
      { elapsedMs: 10000, expectedUrls: [] },
    ];

    it.each(expiryCases)(
      'shows a published URL and removes it at the 10000 ms timeout (elapsed $elapsedMs ms)',
      ({ elapsedMs, expectedUrls }) => {
        const view = renderHook(() => useConsoleCreatedTaskUrls());

        act(() => publishConsoleCreatedTaskUrl(firstUrl));
        act(() => {
          jest.advanceTimersByTime(elapsedMs);
        });

        expect(view.result.current.createdTaskUrls).toEqual(expectedUrls);
      },
    );

    it('expires each published URL on its own timer', () => {
      const view = renderHook(() => useConsoleCreatedTaskUrls());

      act(() => publishConsoleCreatedTaskUrl(firstUrl));
      act(() => {
        jest.advanceTimersByTime(4000);
      });
      act(() => publishConsoleCreatedTaskUrl(secondUrl));
      expect(view.result.current.createdTaskUrls).toEqual([
        firstUrl,
        secondUrl,
      ]);

      act(() => {
        jest.advanceTimersByTime(6000);
      });
      expect(view.result.current.createdTaskUrls).toEqual([secondUrl]);

      act(() => {
        jest.advanceTimersByTime(4000);
      });
      expect(view.result.current.createdTaskUrls).toEqual([]);
    });

    it('removes a URL immediately when it is dismissed before its timeout', () => {
      const view = renderHook(() => useConsoleCreatedTaskUrls());

      act(() => publishConsoleCreatedTaskUrl(firstUrl));
      act(() => {
        jest.advanceTimersByTime(1000);
      });
      act(() => view.result.current.dismissCreatedTaskUrl(firstUrl));

      expect(view.result.current.createdTaskUrls).toEqual([]);
    });
  });
});
