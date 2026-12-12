import { useEffect, useReducer } from 'react';
import {
  type AttachmentKind,
  buildAttachmentKindUrl,
} from '../lib/attachmentMedia';

const attachmentKindCache = new Map<string, AttachmentKind>();
const pendingAttachmentKinds = new Set<string>();

export const resetAttachmentKindCacheForTests = (): void => {
  attachmentKindCache.clear();
  pendingAttachmentKinds.clear();
};

const isAttachmentKind = (value: unknown): value is AttachmentKind =>
  value === 'image' || value === 'video' || value === 'other';

export const useAttachmentKinds = (
  urls: readonly string[],
  itemUrl: string | undefined,
): ReadonlyMap<string, AttachmentKind> => {
  const [, rerender] = useReducer((version: number) => version + 1, 0);
  useEffect(() => {
    if (itemUrl === undefined) return;
    const uncachedUrls = urls.filter((url) => {
      const key = `${itemUrl}\n${url}`;
      return !attachmentKindCache.has(key) && !pendingAttachmentKinds.has(key);
    });
    uncachedUrls.forEach((url) => {
      const key = `${itemUrl}\n${url}`;
      pendingAttachmentKinds.add(key);
      void fetch(buildAttachmentKindUrl(url, itemUrl))
        .then(async (response) => {
          if (!response.ok) return 'other';
          const body: unknown = await response.json();
          return typeof body === 'object' &&
            body !== null &&
            'kind' in body &&
            isAttachmentKind(body.kind)
            ? body.kind
            : 'other';
        })
        .catch(() => 'other' as const)
        .then((kind) => {
          attachmentKindCache.set(key, kind);
          pendingAttachmentKinds.delete(key);
          rerender();
        });
    });
  }, [itemUrl, urls]);
  const result = new Map<string, AttachmentKind>();
  if (itemUrl === undefined) return result;
  urls.forEach((url) => {
    const kind = attachmentKindCache.get(`${itemUrl}\n${url}`);
    if (kind !== undefined) result.set(url, kind);
  });
  return result;
};
