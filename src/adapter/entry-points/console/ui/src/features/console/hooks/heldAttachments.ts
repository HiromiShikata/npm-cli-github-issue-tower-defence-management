import {
  type AttachmentBlobStore,
  AttachmentFilesMissingError,
} from '../lib/attachmentBlobStore';
import {
  attachmentMarkdownFromResult,
  ConsoleAttachmentTransientFailureError,
  ConsoleNetworkError,
  encodeAttachmentContent,
  isNetworkError,
  postConsoleAttachment,
} from '../lib/consoleApi';
import {
  loadHeldAttachmentRetryTime,
  saveHeldAttachmentRetryTime,
} from '../lib/heldAttachmentRetryStorage';
import {
  capHeldUploadRetryTime,
  failedSubmitAutoRetryDelayMs,
} from '../logic/failedSubmitAutoRetry';

export type HeldAttachmentStore = AttachmentBlobStore;

export class HeldUploadWaitingError extends ConsoleNetworkError {
  rateLimited?: true;
  retryNotBeforeEpochMs?: number;

  constructor(message: string, retryNotBeforeEpochMs?: number) {
    super(message);
    this.name = 'HeldUploadWaitingError';
    if (retryNotBeforeEpochMs !== undefined) {
      this.rateLimited = true;
      this.retryNotBeforeEpochMs = retryNotBeforeEpochMs;
    }
  }
}

export type HeldAttachmentResult = {
  fileName: string;
  status: 'held';
  markdown: string;
  retryNotBeforeEpochMs?: number;
};

export const HELD_ATTACHMENT_LINK_PREFIX = 'held-attachment:';

export const heldRetryTimeFor = (
  reported: unknown,
  nowEpochMs: number,
): number =>
  typeof reported === 'number' && Number.isFinite(reported)
    ? capHeldUploadRetryTime(reported, nowEpochMs)
    : nowEpochMs + failedSubmitAutoRetryDelayMs(0);

const HELD_ATTACHMENT_ID_PATTERN = /\(held-attachment:([^)]+)\)/g;

const escapeRegex = (value: string): string =>
  value.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

const heldAttachmentMarkdownPattern = (
  heldId: string,
  fileName: string,
): RegExp =>
  new RegExp(
    `${escapeRegex(heldAttachmentMarkdown(fileName, heldId))}|!\\[(?:(?!\\!\\[)[\\s\\S])*?\\]\\(${HELD_ATTACHMENT_LINK_PREFIX}${escapeRegex(heldId)}\\)`,
    'g',
  );

export const heldAttachmentMarkdown = (
  fileName: string,
  heldId: string,
): string =>
  `![held upload ${fileName}](${HELD_ATTACHMENT_LINK_PREFIX}${heldId})`;

export const heldRetryFailureJson = (
  fileName: string,
  cause: unknown,
): string => {
  const result: {
    fileName: string;
    status: 'failed';
    error: string;
    rateLimited?: true;
    retryNotBeforeEpochMs?: number;
  } = {
    fileName,
    status: 'failed',
    error: cause instanceof Error ? cause.message : String(cause),
  };
  if (
    cause instanceof ConsoleAttachmentTransientFailureError &&
    cause.rateLimited
  ) {
    result.rateLimited = true;
    if (typeof cause.retryNotBeforeEpochMs === 'number') {
      result.retryNotBeforeEpochMs = cause.retryNotBeforeEpochMs;
    }
  }
  return JSON.stringify([result]);
};

export const heldAttachmentIdsIn = (text: string): string[] => [
  ...new Set(
    [...text.matchAll(HELD_ATTACHMENT_ID_PATTERN)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  ),
];

export const assertHeldUploadsDue = (text: string): void => {
  for (const heldId of heldAttachmentIdsIn(text)) {
    const retryNotBeforeEpochMs = loadHeldAttachmentRetryTime(heldId);
    if (
      typeof retryNotBeforeEpochMs === 'number' &&
      retryNotBeforeEpochMs > Date.now()
    ) {
      throw new HeldUploadWaitingError(
        `Held image ${heldId} waits until ${new Date(retryNotBeforeEpochMs).toISOString()}`,
      );
    }
  }
};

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
          const retryNotBeforeEpochMs = heldRetryTimeFor(
            result.retryNotBeforeEpochMs,
            Date.now(),
          );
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
          return holdAttachmentFiles(
            Array.isArray(options.files) ? options.files : [options.files],
            options.store,
            options.createId,
            retryNotBeforeEpochMs,
          );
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
  async (file: File, uploadKey?: string): Promise<string> =>
    postConsoleAttachment({
      pjcode,
      url,
      fileName: file.name,
      uploadKey,
      contentBase64: encodeAttachmentContent(
        new Uint8Array(await file.arrayBuffer()),
      ),
    });

export const uploadHeldAttachmentsInText = async (options: {
  text: string;
  store: HeldAttachmentStore;
  uploadFile: (file: File, uploadKey: string) => Promise<string>;
}): Promise<{ text: string; heldIds: string[] }> => {
  const heldIds = heldAttachmentIdsIn(options.text);
  let text = options.text;
  for (const heldId of heldIds) {
    const retryNotBeforeEpochMs = loadHeldAttachmentRetryTime(heldId);
    if (
      typeof retryNotBeforeEpochMs === 'number' &&
      retryNotBeforeEpochMs > Date.now()
    ) {
      throw new HeldUploadWaitingError(
        `Held attachment ${heldId} waits until ${new Date(retryNotBeforeEpochMs).toISOString()}`,
        retryNotBeforeEpochMs,
      );
    }
    let file: File | undefined;
    try {
      [file] = await options.store.loadAttachments(heldId, 1);
    } catch (error: unknown) {
      if (!(error instanceof AttachmentFilesMissingError)) throw error;
      throw new AttachmentFilesMissingError(
        'The image files for this operation are no longer stored in this browser, so it cannot be sent with them. Its text is kept. Copy the text, discard this entry, and enter it again.',
      );
    }
    if (file === undefined) {
      throw new Error(`The held attachment ${heldId} is not stored.`);
    }
    try {
      const uploadedAttachment = await options.uploadFile(file, heldId);
      const markdown = attachmentMarkdownFromResult(uploadedAttachment);
      text = text.replace(
        heldAttachmentMarkdownPattern(heldId, file.name),
        () => markdown,
      );
    } catch (error: unknown) {
      if (
        error instanceof ConsoleAttachmentTransientFailureError &&
        error.rateLimited
      ) {
        const retryNotBeforeEpochMs = heldRetryTimeFor(
          error.retryNotBeforeEpochMs,
          Date.now(),
        );
        saveHeldAttachmentRetryTime(heldId, retryNotBeforeEpochMs);
        throw new HeldUploadWaitingError(
          `Held attachment ${heldId} waits until ${new Date(retryNotBeforeEpochMs).toISOString()}`,
          retryNotBeforeEpochMs,
        );
      }
      throw error;
    }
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
  uploadFile: (file: File, uploadKey: string) => Promise<string>;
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
