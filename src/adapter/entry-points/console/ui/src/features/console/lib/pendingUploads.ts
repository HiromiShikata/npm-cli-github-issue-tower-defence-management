const UPLOAD_PLACEHOLDER_PATTERN = /!\[uploading ([^\]\n]+)\]\(\)/g;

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

const pendingUploads = new Map<string, Promise<string>[]>();

const pendingUploadKey = (scope: string, fileName: string): string =>
  JSON.stringify([scope, fileName]);

export const uploadingPlaceholderFor = (fileName: string): string =>
  `![uploading ${fileName}]()`;

export const assertNoUnfinishedUploadPlaceholder = (body: string): void => {
  if (body.includes('![uploading ')) {
    throw new Error(
      'The comment was not posted: an image upload has not finished.',
    );
  }
};

export const registerPendingUpload = (
  scope: string,
  fileName: string,
  markdown: Promise<string>,
): void => {
  markdown.catch(() => undefined);
  const key = pendingUploadKey(scope, fileName);
  pendingUploads.set(key, [...(pendingUploads.get(key) ?? []), markdown]);
};

export const registerPendingUploadBatch = (
  scope: string,
  fileNames: string[],
  upload: Promise<string>,
): void => {
  fileNames.forEach((fileName, index) => {
    registerPendingUpload(
      scope,
      fileName,
      upload.then((rawResult) =>
        markdownFromUploadResult(rawResult, index, fileNames.length, fileName),
      ),
    );
  });
};

export const resolvePendingUploadPlaceholders = async (
  scope: string,
  body: string,
): Promise<string> => {
  const occurrences = [...body.matchAll(UPLOAD_PLACEHOLDER_PATTERN)].map(
    (match) => match[1],
  );
  const markdownByOccurrence: string[] = [];
  const nextIndexByName = new Map<string, number>();
  for (const fileName of occurrences) {
    const index = nextIndexByName.get(fileName) ?? 0;
    nextIndexByName.set(fileName, index + 1);
    const entries = pendingUploads.get(pendingUploadKey(scope, fileName));
    const entry = entries?.[index];
    if (entry === undefined) {
      throw new PendingUploadFailedError(
        fileName,
        new Error('the upload is no longer pending; attach the image again'),
      );
    }
    try {
      markdownByOccurrence.push(await entry);
    } catch (cause) {
      throw new PendingUploadFailedError(fileName, cause);
    }
  }
  let occurrence = 0;
  const resolved = body.replace(UPLOAD_PLACEHOLDER_PATTERN, () => {
    const markdown = markdownByOccurrence[occurrence];
    occurrence += 1;
    return markdown;
  });
  for (const [fileName, count] of nextIndexByName) {
    const key = pendingUploadKey(scope, fileName);
    const remaining = (pendingUploads.get(key) ?? []).slice(count);
    if (remaining.length === 0) {
      pendingUploads.delete(key);
    } else {
      pendingUploads.set(key, remaining);
    }
  }
  return resolved;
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
