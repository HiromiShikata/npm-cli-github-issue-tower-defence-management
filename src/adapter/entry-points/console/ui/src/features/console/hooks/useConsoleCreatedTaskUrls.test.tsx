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
});
