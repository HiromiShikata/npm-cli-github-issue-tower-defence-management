import { renderHook, waitFor } from '@testing-library/react';
import {
  resetAttachmentKindCacheForTests,
  useAttachmentKinds,
} from './useAttachmentKinds';

const videoUrl = 'https://github.com/user-attachments/assets/video_1';
const itemUrl = 'https://github.com/acme/repo/issues/1';

describe('useAttachmentKinds retry behavior', () => {
  beforeEach(() => {
    resetAttachmentKindCacheForTests();
  });

  it('retries a failed request and keeps successful results cached', async () => {
    const fetcher = jest
      .fn()
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValue({
        ok: true,
        json: async () => ({ kind: 'video' }),
      });
    global.fetch = fetcher as unknown as typeof fetch;
    const hook = renderHook(() => useAttachmentKinds([videoUrl], itemUrl));

    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    hook.rerender();
    await waitFor(() =>
      expect(hook.result.current.get(videoUrl)).toBe('video'),
    );
    hook.rerender();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
