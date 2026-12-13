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

export const assertNoUnfinishedUploadPlaceholder = (body: string): void => {
  if (body.includes('![uploading ')) {
    throw new Error(
      'The comment was not posted: an image upload has not finished.',
    );
  }
};

type PendingUpload = { readonly markdown: Promise<string> };

const pendingUploads = new Map<string, PendingUpload[]>();

const pendingUploadKey = (scope: string, fileName: string): string =>
  JSON.stringify([scope, fileName]);

const registerPendingUpload = (
  scope: string,
  fileName: string,
  markdown: Promise<string>,
): PendingUpload => {
  markdown.catch(() => undefined);
  const entry: PendingUpload = { markdown };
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

// Registers every file of one upload request. Returns the release function the
// caller runs once the request settles: any upload still registered then has
// no placeholder left to claim, so it must not linger for a later send.
export const registerPendingUploadBatch = (
  scope: string,
  fileNames: string[],
  upload: Promise<string>,
): (() => void) => {
  const entries = fileNames.map((fileName, index) => ({
    fileName,
    entry: registerPendingUpload(
      scope,
      fileName,
      upload.then((rawResult) =>
        markdownFromUploadResult(rawResult, index, fileNames.length, fileName),
      ),
    ),
  }));
  return () => {
    for (const { fileName, entry } of entries) {
      releasePendingUpload(scope, fileName, entry);
    }
  };
};

export type ClaimedPendingUploads = {
  resolve: () => Promise<string>;
};

// Claims the uploads a body's placeholders refer to. The claim is taken
// synchronously when the comment is sent, so a later release cannot strip it.
// The k-th placeholder of a file name claims the k-th upload registered for it.
export const claimPendingUploads = (
  scope: string,
  body: string,
): ClaimedPendingUploads => {
  const claimed: { fileName: string; entry: PendingUpload }[] = [];
  const nextIndexByName = new Map<string, number>();
  for (const match of body.matchAll(UPLOAD_PLACEHOLDER_PATTERN)) {
    const fileName = match[1];
    const index = nextIndexByName.get(fileName) ?? 0;
    nextIndexByName.set(fileName, index + 1);
    const entry = pendingUploads.get(pendingUploadKey(scope, fileName))?.[
      index
    ];
    if (entry === undefined) {
      throw new PendingUploadFailedError(
        fileName,
        new Error('the upload is no longer pending; attach the image again'),
      );
    }
    claimed.push({ fileName, entry });
  }
  for (const { fileName, entry } of claimed) {
    releasePendingUpload(scope, fileName, entry);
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

// Reads one file's markdown out of an upload response. A single file's response
// is the markdown itself; several files come back as a JSON array in file order.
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
