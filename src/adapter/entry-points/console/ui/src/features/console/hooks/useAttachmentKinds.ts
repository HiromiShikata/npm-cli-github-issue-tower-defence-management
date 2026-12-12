import { useEffect, useReducer, useRef } from 'react';
import {
  type AttachmentKind,
  buildAttachmentKindUrl,
} from '../lib/attachmentMedia';

const attachmentKindCache = new Map<string, AttachmentKind>();
const pendingAttachmentKinds = new Set<string>();
const attachmentKindAttempts = new Map<string, number>();
const attachmentKindFailureTimes = new Map<string, number>();
const attachmentKindRetryTimers = new Map<
  string,
  ReturnType<typeof setTimeout>
>();
const ATTACHMENT_KIND_RETRY_COOLDOWN_MS = 60_000;

export const resetAttachmentKindCacheForTests = (): void => {
  attachmentKindCache.clear();
  pendingAttachmentKinds.clear();
  attachmentKindAttempts.clear();
  attachmentKindFailureTimes.clear();
  attachmentKindRetryTimers.forEach((timer) => {
    clearTimeout(timer);
  });
  attachmentKindRetryTimers.clear();
};

const isAttachmentKind = (value: unknown): value is AttachmentKind =>
  value === 'image' || value === 'video' || value === 'other';

export const useAttachmentKinds = (
  urls: readonly string[],
  itemUrl: string | undefined,
): ReadonlyMap<string, AttachmentKind> => {
  const [retryVersion, rerender] = useReducer(
    (version: number) => version + 1,
    0,
  );
  const transientFailureKinds = useRef(new Map<string, AttachmentKind>());
  const urlsKey = urls.join('\n');
  const effectKey = JSON.stringify([itemUrl, urlsKey, retryVersion]);
  useEffect(() => {
    const [effectItemUrl, effectUrlsKey] = JSON.parse(effectKey) as [
      string | null,
      string,
      number,
    ];
    if (effectItemUrl === null) return;
    const effectUrls = effectUrlsKey === '' ? [] : effectUrlsKey.split('\n');
    const effectKeys = effectUrls.map((url) => `${effectItemUrl}\n${url}`);
    const scheduleRetry = (key: string) => {
      if (attachmentKindRetryTimers.has(key)) return;
      const timer = setTimeout(() => {
        attachmentKindRetryTimers.delete(key);
        rerender();
      }, ATTACHMENT_KIND_RETRY_COOLDOWN_MS);
      attachmentKindRetryTimers.set(key, timer);
    };
    const uncachedUrls = effectUrls.filter((url) => {
      const key = `${effectItemUrl}\n${url}`;
      if (attachmentKindCache.has(key) || pendingAttachmentKinds.has(key)) {
        return false;
      }
      const failureTime = attachmentKindFailureTimes.get(key);
      if (failureTime !== undefined) {
        if (Date.now() - failureTime < ATTACHMENT_KIND_RETRY_COOLDOWN_MS) {
          scheduleRetry(key);
          return false;
        }
        attachmentKindFailureTimes.delete(key);
      }
      return true;
    });
    uncachedUrls.forEach((url) => {
      const key = `${effectItemUrl}\n${url}`;
      attachmentKindAttempts.set(
        key,
        (attachmentKindAttempts.get(key) ?? 0) + 1,
      );
      pendingAttachmentKinds.add(key);
      void fetch(buildAttachmentKindUrl(url, effectItemUrl))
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
          attachmentKindFailureTimes.delete(key);
          transientFailureKinds.current.delete(key);
          pendingAttachmentKinds.delete(key);
          rerender();
        })
        .catch(() => {
          if ((attachmentKindAttempts.get(key) ?? 0) >= 2) {
            attachmentKindFailureTimes.set(key, Date.now());
            transientFailureKinds.current.set(key, 'other');
          } else {
            transientFailureKinds.current.set(key, 'other');
          }
          pendingAttachmentKinds.delete(key);
          rerender();
        });
    });
    return () => {
      effectKeys.forEach((key) => {
        const timer = attachmentKindRetryTimers.get(key);
        if (timer !== undefined) {
          clearTimeout(timer);
          attachmentKindRetryTimers.delete(key);
        }
      });
    };
  }, [effectKey]);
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
