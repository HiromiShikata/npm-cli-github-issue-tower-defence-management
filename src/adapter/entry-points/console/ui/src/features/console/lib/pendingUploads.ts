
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

export const uploadingPlaceholderFor = (fileName: string): string =>
  `![uploading ${fileName}]()`;

const pendingUploads = new Map<string, Promise<string>>();

const pendingUploadKey = (scope: string, fileName: string): string =>
  JSON.stringify([scope, fileName]);

export const registerPendingUpload = (
  scope: string,
  fileName: string,
  markdown: Promise<string>,
): void => {
  markdown.catch(() => undefined);
  pendingUploads.set(pendingUploadKey(scope, fileName), markdown);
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
  const fileNames = new Set<string>();
  for (const match of body.matchAll(UPLOAD_PLACEHOLDER_PATTERN)) {
    fileNames.add(match[1]);
  }
  let resolved = body;
  for (const fileName of fileNames) {
    const key = pendingUploadKey(scope, fileName);
    const markdown = pendingUploads.get(key);
    if (markdown === undefined) {
      throw new PendingUploadFailedError(
        fileName,
        new Error('the upload is no longer pending; attach the image again'),
      );
    }
    let uploaded: string;
    try {
      uploaded = await markdown;
    } catch (cause) {
      throw new PendingUploadFailedError(fileName, cause);
    }
    resolved = resolved.split(uploadingPlaceholderFor(fileName)).join(uploaded);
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
