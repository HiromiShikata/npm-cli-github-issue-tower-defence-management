import { act, renderHook, waitFor } from '@testing-library/react';
import {
  resetAttachmentKindCacheForTests,
  useAttachmentKinds,
} from './useAttachmentKinds';

const videoUrl = 'https://github.com/user-attachments/assets/video_1';
const itemUrl = 'https://github.com/acme/repo/issues/1';

describe('useAttachmentKinds', () => {
  beforeEach(() => {
    resetAttachmentKindCacheForTests();
  });

  it('fetches each URL once and returns the fetched kind', async () => {
    const fetcher = jest.fn(async () => ({
      ok: true,
      json: async () => ({ kind: 'video' }),
    }));
    global.fetch = fetcher as unknown as typeof fetch;
    const first = renderHook(() => useAttachmentKinds([videoUrl], itemUrl));
    await waitFor(() =>
      expect(first.result.current.get(videoUrl)).toBe('video'),
    );
    const second = renderHook(() => useAttachmentKinds([videoUrl], itemUrl));
    await act(async () => undefined);
    expect(second.result.current.get(videoUrl)).toBe('video');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('stores other when the request fails', async () => {
    global.fetch = jest.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const { result } = renderHook(() =>
      useAttachmentKinds([videoUrl], itemUrl),
    );
    await waitFor(() => expect(result.current.get(videoUrl)).toBe('other'));
  });

  it('returns an empty map and makes no request without an item URL', () => {
    const fetcher = jest.fn();
    global.fetch = fetcher as unknown as typeof fetch;
    const { result } = renderHook(() =>
      useAttachmentKinds([videoUrl], undefined),
    );
    expect(result.current.size).toBe(0);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
