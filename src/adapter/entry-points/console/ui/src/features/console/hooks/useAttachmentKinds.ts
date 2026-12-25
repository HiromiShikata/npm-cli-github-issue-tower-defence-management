import { useEffect, useMemo, useReducer, useRef } from 'react';
import {
  type AttachmentKind,
  buildAttachmentKindUrl,
  readStoredVideoAttachmentKind,
} from '../lib/attachmentMedia';

const attachmentKindCache = new Map<string, AttachmentKind>();
const attachmentKindNetworkRefreshKeys = new Set<string>();
const ATTACHMENT_KIND_STORAGE_KEY = 'console-attachment-kinds-v1';
const pendingAttachmentKinds = new Set<string>();
const attachmentKindPromises = new Map<string, Promise<void>>();
const attachmentKindAttempts = new Map<string, number>();
const attachmentKindFailureTimes = new Map<string, number>();
const attachmentKindRetryTimers = new Map<
  string,
  ReturnType<typeof setTimeout>
>();
const ATTACHMENT_KIND_RETRY_COOLDOWN_MS = 60_000;
const ATTACHMENT_KIND_STORAGE_MAX_ENTRIES = 500;

const readStoredAttachmentKinds = (): void => {
  try {
    const raw = localStorage.getItem(ATTACHMENT_KIND_STORAGE_KEY);
    if (raw === null) return;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return;
    Object.entries(parsed).forEach(([key, value]) => {
      if (isAttachmentKind(value)) attachmentKindCache.set(key, value);
    });
  } catch {
    return;
  }
};

const persistAttachmentKind = (key: string, kind: AttachmentKind): void => {
  try {
    const raw = localStorage.getItem(ATTACHMENT_KIND_STORAGE_KEY);
    const parsed: unknown = raw === null ? {} : JSON.parse(raw);
    const stored =
      typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? parsed
        : {};
    const entries = Object.entries({ ...stored, [key]: kind });
    const bounded = Object.fromEntries(
      entries.slice(-ATTACHMENT_KIND_STORAGE_MAX_ENTRIES),
    );
    localStorage.setItem(ATTACHMENT_KIND_STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    return;
  }
};

export const resetAttachmentKindCacheForTests = (): void => {
  attachmentKindCache.forEach((_kind, key) => {
    attachmentKindNetworkRefreshKeys.add(key);
  });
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

readStoredAttachmentKinds();

export const prefetchAttachmentKinds = async (
  itemUrl: string,
  urls: readonly string[],
  fetchUrl: ((url: string) => Promise<Response>) | undefined = undefined,
): Promise<void> => {
  const request = fetchUrl ?? ((url: string) => fetch(url));
  await Promise.all(
    urls.map(async (url) => {
      const key = `${itemUrl}\n${url}`;
      if (attachmentKindCache.has(key)) return;
      const existing = attachmentKindPromises.get(key);
      if (existing !== undefined) {
        await existing;
        return;
      }
      const requestPromise = (async (): Promise<void> => {
        try {
          let storedKind: AttachmentKind | undefined;
          try {
            storedKind = await readStoredVideoAttachmentKind(url, itemUrl);
          } catch (cause) {
            console.warn(
              'Failed to read the stored attachment kind:',
              url,
              cause,
            );
          }
          if (storedKind !== undefined) {
            attachmentKindCache.set(key, storedKind);
            persistAttachmentKind(key, storedKind);
            return;
          }
          const response = await request(buildAttachmentKindUrl(url, itemUrl));
          if (!response.ok) return;
          const body: unknown = await response.json();
          if (
            typeof body === 'object' &&
            body !== null &&
            'kind' in body &&
            isAttachmentKind(body.kind)
          ) {
            attachmentKindCache.set(key, body.kind);
            persistAttachmentKind(key, body.kind);
          }
        } catch {
          return;
        }
      })();
      attachmentKindPromises.set(key, requestPromise);
      try {
        await requestPromise;
      } finally {
        attachmentKindPromises.delete(key);
      }
    }),
  );
};

export const readCachedAttachmentKind = (
  itemUrl: string,
  url: string,
): AttachmentKind | undefined => attachmentKindCache.get(`${itemUrl}\n${url}`);

export const useAttachmentKinds = (
  urls: readonly string[],
  itemUrl: string | undefined,
): ReadonlyMap<string, AttachmentKind> => {
  readStoredAttachmentKinds();
  const [retryVersion, rerender] = useReducer(
    (version: number) => version + 1,
    0,
  );
  const transientFailureKinds = useRef(new Map<string, AttachmentKind>());
  const urlsKey = urls.join('\n');
  const cachedValuesKey = urls
    .map((url) => attachmentKindCache.get(`${itemUrl ?? ''}\n${url}`) ?? '')
    .join('\n');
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
      if (
        (attachmentKindCache.has(key) &&
          !attachmentKindNetworkRefreshKeys.has(key)) ||
        pendingAttachmentKinds.has(key)
      ) {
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
      void readStoredVideoAttachmentKind(url, effectItemUrl)
        .catch((cause) => {
          console.warn(
            'Failed to read the stored attachment kind:',
            url,
            cause,
          );
          return undefined;
        })
        .then((storedKind) => {
          if (storedKind !== undefined) return storedKind;
          return fetch(buildAttachmentKindUrl(url, effectItemUrl)).then(
            async (response) => {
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
            },
          );
        })
        .then((kind) => {
          attachmentKindCache.set(key, kind);
          attachmentKindNetworkRefreshKeys.delete(key);
          persistAttachmentKind(key, kind);
          attachmentKindFailureTimes.delete(key);
          transientFailureKinds.current.delete(key);
          pendingAttachmentKinds.delete(key);
          rerender();
        })
        .catch(() => {
          if (attachmentKindNetworkRefreshKeys.has(key)) {
            attachmentKindCache.delete(key);
          }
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
  return useMemo(() => {
    void retryVersion;
    void cachedValuesKey;
    const result = new Map<string, AttachmentKind>();
    if (itemUrl === undefined) return result;
    const memoizedUrls = urlsKey === '' ? [] : urlsKey.split('\n');
    memoizedUrls.forEach((url) => {
      const kind = attachmentKindCache.get(`${itemUrl}\n${url}`);
      const failedKind = transientFailureKinds.current.get(
        `${itemUrl}\n${url}`,
      );
      if (failedKind !== undefined) result.set(url, failedKind);
      else if (kind !== undefined) result.set(url, kind);
    });
    return result;
  }, [itemUrl, urlsKey, cachedValuesKey, retryVersion]);
};
