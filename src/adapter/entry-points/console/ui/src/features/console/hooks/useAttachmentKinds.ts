import { useEffect, useReducer, useRef } from 'react';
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
  const transientFailureKinds = useRef(new Map<string, AttachmentKind>());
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
          if (!response.ok)
            throw new Error(
              `attachment kind request failed: ${response.status}`,
            );
          const body: unknown = await response.json();
          if (!(
            typeof body === 'object' &&
            body !== null &&
            'kind' in body &&
            isAttachmentKind(body.kind)
          )) {
            throw new Error('invalid attachment kind response');
          }
          return body.kind;
        })
        .then((kind) => {
          attachmentKindCache.set(key, kind);
          transientFailureKinds.current.delete(key);
          pendingAttachmentKinds.delete(key);
          rerender();
        })
        .catch(() => {
          transientFailureKinds.current.set(key, 'other');
          pendingAttachmentKinds.delete(key);
          rerender();
        });
    });
  }, [itemUrl, urls]);
  const result = new Map<string, AttachmentKind>();
  if (itemUrl === undefined) return result;
  urls.forEach((url) => {
    const kind = attachmentKindCache.get(`${itemUrl}\n${url}`);
    const failedKind = transientFailureKinds.current.get(`${itemUrl}\n${url}`);
    if (kind !== undefined) result.set(url, kind);
    else if (failedKind !== undefined) result.set(url, failedKind);
  });
  return result;
};
