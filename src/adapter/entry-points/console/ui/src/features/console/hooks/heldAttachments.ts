import type { AttachmentBlobStore } from '../lib/attachmentBlobStore';
import {
  attachmentMarkdownFromResult,
  ConsoleAttachmentTransientFailureError,
  encodeAttachmentContent,
  isNetworkError,
  postConsoleAttachment,
} from '../lib/consoleApi';
import { saveHeldAttachmentRetryTime } from '../lib/heldAttachmentRetryStorage';
import { failedSubmitAutoRetryDelayMs } from '../logic/failedSubmitAutoRetry';

export type HeldAttachmentStore = AttachmentBlobStore;

export type HeldAttachmentResult = {
  fileName: string;
  status: 'held';
  markdown: string;
  retryNotBeforeEpochMs?: number;
};

export const HELD_ATTACHMENT_LINK_PREFIX = 'held-attachment:';

const HELD_ATTACHMENT_ID_PATTERN = /\(held-attachment:([^)]+)\)/g;

const heldAttachmentMarkdownPattern = (heldId: string): RegExp =>
  new RegExp(
    `!\\[(?:(?!\\!\\[)[\\s\\S])*?\\]\\(${HELD_ATTACHMENT_LINK_PREFIX}${heldId.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}\\)`,
    'g',
  );

export const heldAttachmentMarkdown = (
  fileName: string,
  heldId: string,
): string =>
  `![held upload ${fileName}](${HELD_ATTACHMENT_LINK_PREFIX}${heldId})`;

export const heldAttachmentIdsIn = (text: string): string[] => [
  ...new Set(
    [...text.matchAll(HELD_ATTACHMENT_ID_PATTERN)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  ),
];

export const holdAttachmentFiles = async (
  files: File[],
  store: HeldAttachmentStore,
  createId: () => string,
  retryNotBeforeEpochMs?: number,
): Promise<string> => {
  const results: HeldAttachmentResult[] = [];
  for (const file of files) {
    const heldId = createId();
    await store.putAttachments(heldId, [file]);
    if (retryNotBeforeEpochMs !== undefined) {
      saveHeldAttachmentRetryTime(heldId, retryNotBeforeEpochMs);
    }
    results.push({
      fileName: file.name,
      status: 'held',
      markdown: heldAttachmentMarkdown(file.name, heldId),
      ...(retryNotBeforeEpochMs === undefined ? {} : { retryNotBeforeEpochMs }),
    });
  }
  return JSON.stringify(results);
};

export const uploadOrHoldAttachments = async (options: {
  files: File | File[];
  online: boolean;
  uploadFiles: (files: File | File[]) => Promise<string>;
  store: HeldAttachmentStore;
  createId: () => string;
  onRetryScheduled?: (retryNotBeforeEpochMs: number) => void;
}): Promise<string> => {
  if (options.online) {
    try {
      const rawResult = await options.uploadFiles(options.files);
      let results: {
        fileName: string;
        status: 'uploaded' | 'held' | 'failed';
        rateLimited?: boolean;
        permanent?: boolean;
        retryNotBeforeEpochMs?: number;
        [key: string]: unknown;
      }[];
      try {
        const parsed: unknown = JSON.parse(rawResult);
        results = Array.isArray(parsed) ? parsed : [];
      } catch {
        return rawResult;
      }
      const files = Array.isArray(options.files)
        ? options.files
        : [options.files];
      const heldResults = await Promise.all(
        results.map(async (result) => {
          if (
            result.status !== 'failed' ||
            result.rateLimited !== true ||
            result.permanent === true
          ) {
            return result;
          }
          const file =
            results.length === files.length
              ? files[results.indexOf(result)]
              : files.find((candidate) => candidate.name === result.fileName);
          if (file === undefined) {
            return result;
          }
          const retryNotBeforeEpochMs =
            result.retryNotBeforeEpochMs ??
            Date.now() + failedSubmitAutoRetryDelayMs(0);
          const heldResult = JSON.parse(
            await holdAttachmentFiles(
              [file],
              options.store,
              options.createId,
              retryNotBeforeEpochMs,
            ),
          ) as HeldAttachmentResult[];
          return heldResult[0] ?? result;
        }),
      );
      return JSON.stringify(heldResults);
    } catch (cause: unknown) {
      if (!isNetworkError(cause)) {
        if (
          cause instanceof ConsoleAttachmentTransientFailureError &&
          cause.rateLimited
        ) {
          const retryNotBeforeEpochMs =
            cause.retryNotBeforeEpochMs ??
            Date.now() + failedSubmitAutoRetryDelayMs(0);
          options.onRetryScheduled?.(retryNotBeforeEpochMs);
          await new Promise<void>((resolve) => {
            globalThis.setTimeout(
              resolve,
              Math.max(0, retryNotBeforeEpochMs - Date.now()),
            );
          });
          try {
            return await options.uploadFiles(options.files);
          } catch (retryCause: unknown) {
            if (
              retryCause instanceof ConsoleAttachmentTransientFailureError &&
              retryCause.rateLimited
            ) {
              return holdAttachmentFiles(
                Array.isArray(options.files) ? options.files : [options.files],
                options.store,
                options.createId,
                retryCause.retryNotBeforeEpochMs ?? retryNotBeforeEpochMs,
              );
            }
            throw retryCause;
          }
        }
        throw cause;
      }
    }
  }
  return holdAttachmentFiles(
    Array.isArray(options.files) ? options.files : [options.files],
    options.store,
    options.createId,
  );
};

export const uploadConsoleAttachmentFile =
  (pjcode: string, url: string) =>
  async (file: File): Promise<string> =>
    postConsoleAttachment({
      pjcode,
      url,
      fileName: file.name,
      contentBase64: encodeAttachmentContent(
        new Uint8Array(await file.arrayBuffer()),
      ),
    });

export const uploadHeldAttachmentsInText = async (options: {
  text: string;
  store: HeldAttachmentStore;
  uploadFile: (file: File) => Promise<string>;
}): Promise<{ text: string; heldIds: string[] }> => {
  const heldIds = heldAttachmentIdsIn(options.text);
  let text = options.text;
  for (const heldId of heldIds) {
    const [file] = await options.store.loadAttachments(heldId, 1);
    if (file === undefined) {
      throw new Error(`The held attachment ${heldId} is not stored.`);
    }
    const markdown = attachmentMarkdownFromResult(
      await options.uploadFile(file),
    );
    text = text.replace(heldAttachmentMarkdownPattern(heldId), () => markdown);
  }
  return { text, heldIds };
};

export const heldAttachmentIdsInRequestBody = (
  requestBody: Record<string, unknown>,
): string[] => [
  ...new Set(
    Object.values(requestBody).flatMap((value) =>
      typeof value === 'string' ? heldAttachmentIdsIn(value) : [],
    ),
  ),
];

export const requestBodyHasHeldAttachments = (
  requestBody: Record<string, unknown>,
): boolean =>
  Object.values(requestBody).some(
    (value) =>
      typeof value === 'string' && heldAttachmentIdsIn(value).length > 0,
  );

export const uploadHeldAttachmentsInRequestBody = async (options: {
  requestBody: Record<string, unknown>;
  store: HeldAttachmentStore;
  uploadFile: (file: File) => Promise<string>;
}): Promise<{ requestBody: Record<string, unknown>; heldIds: string[] }> => {
  const requestBody: Record<string, unknown> = { ...options.requestBody };
  const heldIds: string[] = [];
  for (const [key, value] of Object.entries(options.requestBody)) {
    if (typeof value !== 'string') {
      continue;
    }
    const resolved = await uploadHeldAttachmentsInText({
      text: value,
      store: options.store,
      uploadFile: options.uploadFile,
    });
    requestBody[key] = resolved.text;
    heldIds.push(...resolved.heldIds);
  }
  return { requestBody, heldIds };
};

export const discardHeldAttachments = async (
  heldIds: string[],
  store: HeldAttachmentStore,
): Promise<void> => {
  await Promise.all(
    heldIds.map((heldId) =>
      store.deleteAttachments(heldId).catch((cause: unknown) => {
        console.warn(
          'Failed to delete a held attachment after posting:',
          cause,
        );
      }),
    ),
  );
};
