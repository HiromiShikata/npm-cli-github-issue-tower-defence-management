import { act, renderHook, waitFor } from '@testing-library/react';
import * as ReactModule from 'react';
import * as attachmentMedia from '../lib/attachmentMedia';
import {
  buildAttachmentMediaUrl,
  storedMediaCacheKeyOf,
} from '../lib/attachmentMedia';
import {
  resetAttachmentKindCacheForTests,
  useAttachmentKinds,
} from './useAttachmentKinds';

const videoUrl = 'https://github.com/user-attachments/assets/video_1';
const itemUrl = 'https://github.com/acme/repo/issues/1';

describe('useAttachmentKinds', () => {
  beforeEach(() => {
    resetAttachmentKindCacheForTests();
    localStorage.removeItem('console-attachment-kinds-v1');
    Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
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

  it.each([
    { name: 'stored video media', stored: true, expectedKind: 'video' },
    { name: 'unstored media', stored: false, expectedKind: 'image' },
  ])('uses the expected source for $name', async ({ stored, expectedKind }) => {
    const entries = new Map<string, Response>();
    const storedVideoResponse = new Response('', {
      headers: { 'content-type': 'video/mp4' },
    });
    const cache = {
      match: async (key: string) =>
        entries.get(key) ?? (stored ? storedVideoResponse : undefined),
    };
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: { open: async () => cache },
    });
    Object.defineProperty(window, 'caches', {
      configurable: true,
      value: { open: async () => cache },
    });
    if (stored) {
      const cacheKey = storedMediaCacheKeyOf(
        buildAttachmentMediaUrl(videoUrl, itemUrl),
      );
      expect(cacheKey).not.toBeNull();
      entries.set(
        cacheKey as string,
        new Response('', { headers: { 'content-type': 'video/mp4' } }),
      );
    }
    const fetcher = jest.fn(async () => ({
      ok: true,
      json: async () => ({ kind: expectedKind }),
    }));
    global.fetch = fetcher as unknown as typeof fetch;
    const storedKindReader = jest
      .spyOn(attachmentMedia, 'readStoredVideoAttachmentKind')
      .mockResolvedValue(stored ? 'video' : undefined);

    const { result } = renderHook(() =>
      useAttachmentKinds([videoUrl], itemUrl),
    );

    await waitFor(() =>
      expect(result.current.get(videoUrl)).toBe(expectedKind),
    );
    if (stored) {
      expect(fetcher).not.toHaveBeenCalled();
    } else {
      expect(fetcher).toHaveBeenCalledWith(
        expect.stringContaining('/api/attachment-kind'),
      );
    }
    storedKindReader.mockRestore();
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

  it('hydrates resolved kinds on the first render after a module reset', async () => {
    const fetcher = jest.fn(async () => ({
      ok: true,
      json: async () => ({ kind: 'video' }),
    }));
    global.fetch = fetcher as unknown as typeof fetch;
    const first = renderHook(() => useAttachmentKinds([videoUrl], itemUrl));
    await waitFor(() =>
      expect(first.result.current.get(videoUrl)).toBe('video'),
    );

    jest.resetModules();
    jest.doMock('react', () => ReactModule);
    const reloadedModule =
      require('./useAttachmentKinds') as typeof import('./useAttachmentKinds');
    const secondFetcher = jest
      .fn()
      .mockRejectedValue(new Error('attachment kind cache miss'));
    global.fetch = secondFetcher as unknown as typeof fetch;
    const second = renderHook(() =>
      reloadedModule.useAttachmentKinds([videoUrl], itemUrl),
    );

    await waitFor(() =>
      expect(second.result.current.get(videoUrl)).toBe('video'),
    );
    expect(secondFetcher).not.toHaveBeenCalled();
    jest.dontMock('react');
  });

  it('keeps the returned map identity stable when inputs are equal', () => {
    const { result, rerender } = renderHook(() =>
      useAttachmentKinds([], itemUrl),
    );
    const firstMap = result.current;

    rerender();

    expect(result.current).toBe(firstMap);
  });
});
