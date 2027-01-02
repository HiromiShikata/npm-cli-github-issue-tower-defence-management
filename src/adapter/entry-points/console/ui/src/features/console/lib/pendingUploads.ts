const UPLOAD_PLACEHOLDER_PATTERN = /!\[uploading ([^\]]+)\]\(\)/g;

const placeholderIdentifierFor = (fileName: string): string =>
  encodeURIComponent(fileName);

const fileNameFromPlaceholderIdentifier = (identifier: string): string =>
  decodeURIComponent(identifier);

export class PendingUploadFailedError extends Error {
  readonly fileName: string;

  constructor(fileName: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      `Image upload failed for ${fileName}; the comment was not posted. ${reason}`,
    );
    this.name = 'PendingUploadFailedError';
    this.fileName = fileName;
  }
}

export const uploadingPlaceholderFor = (fileName: string): string =>
  `![uploading ${placeholderIdentifierFor(fileName)}]()`;

export const assertNoUnfinishedUploadPlaceholder = (body: string): void => {
  if (body.includes('![uploading ')) {
    throw new Error(
      'The comment was not posted: an image upload has not finished.',
    );
  }
};

type PendingUpload = {
  readonly markdown: Promise<string>;
  readonly sequence: number;
};

let nextUploadSequence = 0;

const pendingUploads = new Map<string, PendingUpload[]>();

const receivedUploads = new Map<string, PendingUpload[]>();

const pendingUploadKey = (scope: string, fileName: string): string =>
  JSON.stringify([scope, fileName]);

export const assertNoUnfinishedUploadPlaceholderInRequest = (
  requestBody: Record<string, unknown>,
): void => {
  for (const value of Object.values(requestBody)) {
    if (typeof value === 'string') {
      assertNoUnfinishedUploadPlaceholder(value);
    }
  }
};

const registerPendingUpload = (
  scope: string,
  fileName: string,
  markdown: Promise<string>,
): PendingUpload => {
  markdown.catch(() => undefined);
  const entry: PendingUpload = { markdown, sequence: nextUploadSequence };
  nextUploadSequence += 1;
  const key = pendingUploadKey(scope, fileName);
  pendingUploads.set(key, [...(pendingUploads.get(key) ?? []), entry]);
  return entry;
};

const releasePendingUpload = (
  scope: string,
  fileName: string,
  entry: PendingUpload,
): void => {
  const key = pendingUploadKey(scope, fileName);
  const remaining = (pendingUploads.get(key) ?? []).filter(
    (candidate) => candidate !== entry,
  );
  if (remaining.length === 0) {
    pendingUploads.delete(key);
  } else {
    pendingUploads.set(key, remaining);
  }
};

const recordReceivedUpload = (
  scope: string,
  fileName: string,
  entry: PendingUpload,
): void => {
  const key = pendingUploadKey(scope, fileName);
  const received = [...(receivedUploads.get(key) ?? []), entry];
  receivedUploads.set(
    key,
    received.sort((left, right) => left.sequence - right.sequence),
  );
};

export const registerPendingUploadBatch = (
  scope: string,
  fileNames: string[],
  upload: Promise<string>,
): (() => void) => {
  const entries = fileNames.map((fileName, index) => {
    receivedUploads.delete(pendingUploadKey(scope, fileName));
    const markdown = upload.then((rawResult) =>
      markdownFromUploadResult(rawResult, index, fileNames.length, fileName),
    );
    const entry = registerPendingUpload(scope, fileName, markdown);
    markdown.then(
      () => recordReceivedUpload(scope, fileName, entry),
      () => undefined,
    );
    return { fileName, entry };
  });
  return () => {
    for (const { fileName, entry } of entries) {
      releasePendingUpload(scope, fileName, entry);
    }
  };
};

export type ClaimedPendingUploads = {
  resolve: () => Promise<string>;
};

export const claimPendingUploads = (
  scope: string,
  body: string,
): ClaimedPendingUploads => {
  const fileNamesInBody = [...body.matchAll(UPLOAD_PLACEHOLDER_PATTERN)].map(
    (match) => fileNameFromPlaceholderIdentifier(match[1] ?? ''),
  );
  const claimed: { fileName: string; entry: PendingUpload }[] = [];
  const nextIndexByName = new Map<string, number>();
  for (const fileName of fileNamesInBody) {
    const key = pendingUploadKey(scope, fileName);
    const registered = pendingUploads.get(key) ?? [];
    const received = receivedUploads.get(key) ?? [];
    const occurrences = fileNamesInBody.filter(
      (name) => name === fileName,
    ).length;
    if (registered.length === 0 && received.length < occurrences) {
      throw new PendingUploadFailedError(
        fileName,
        new Error(
          'the upload is no longer pending: remove its placeholder line and attach the image again',
        ),
      );
    }
    if (
      (registered.length > 0 && registered.length !== occurrences) ||
      (registered.length === 0 && received.length !== occurrences)
    ) {
      throw new PendingUploadFailedError(
        fileName,
        new Error(
          'an earlier upload with this file name is still in progress or its placeholder was removed: wait for the uploads to finish, then send again',
        ),
      );
    }
    const candidates = registered.length > 0 ? registered : received;
    const index = nextIndexByName.get(fileName) ?? 0;
    nextIndexByName.set(fileName, index + 1);
    claimed.push({ fileName, entry: candidates[index] });
  }
  return {
    resolve: async () => {
      const markdowns: string[] = [];
      for (const { fileName, entry } of claimed) {
        try {
          markdowns.push(await entry.markdown);
        } catch (cause) {
          throw new PendingUploadFailedError(fileName, cause);
        }
      }
      let occurrence = 0;
      return body.replace(UPLOAD_PLACEHOLDER_PATTERN, () => {
        const markdown = markdowns[occurrence];
        occurrence += 1;
        return markdown;
      });
    },
  };
};

type UploadResultItem = {
  status?: string;
  markdown?: string;
  error?: string;
};

export const markdownFromUploadResult = (
  rawResult: string,
  fileIndex: number,
  fileCount: number,
  fileName: string,
): string => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawResult);
  } catch {
    if (fileCount === 1) {
      return rawResult;
    }
    throw new Error(`Upload failed: ${fileName}`);
  }
  if (!Array.isArray(parsed)) {
    if (fileCount === 1) {
      return rawResult;
    }
    throw new Error(`Upload failed: ${fileName}`);
  }
  const result = parsed[fileIndex] as UploadResultItem | undefined;
  if (
    (result?.status === 'uploaded' || result?.status === 'held') &&
    typeof result.markdown === 'string'
  ) {
    return result.markdown;
  }
  throw new Error(result?.error ?? 'failed to upload file');
};
