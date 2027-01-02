const UPLOAD_PLACEHOLDER_PATTERN = /!\[uploading ([^\]]+)\]\(\)/g;

const placeholderIdentifierFor = (displayName: string): string =>
  encodeURIComponent(displayName);

const fileNameFromPlaceholderIdentifier = (identifier: string): string =>
  decodeURIComponent(identifier);

export const uploadDisplayNameFor = (
  fileName: string,
  ordinal: number,
): string => (ordinal === 1 ? fileName : `${fileName} (${ordinal})`);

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

export const uploadingPlaceholderFor = (displayName: string): string =>
  `![uploading ${placeholderIdentifierFor(displayName)}]()`;

export const assertNoUnfinishedUploadPlaceholder = (body: string): void => {
  if (body.includes('![uploading ')) {
    throw new Error(
      'The comment was not posted: an image upload has not finished.',
    );
  }
};

type PendingUpload = {
  readonly markdown: Promise<string>;
  readonly order: number;
};

const pendingUploads = new Map<string, PendingUpload[]>();
const receivedUploads = new Map<string, PendingUpload[]>();
let nextUploadOrder = 0;

const pendingUploadKey = (scope: string, displayName: string): string =>
  JSON.stringify([scope, displayName]);

const entriesFor = (
  uploads: Map<string, PendingUpload[]>,
  scope: string,
  displayName: string,
): PendingUpload[] => uploads.get(pendingUploadKey(scope, displayName)) ?? [];

export const allocateUploadDisplayName = (
  scope: string,
  fileName: string,
  draftBody: string,
): string => {
  for (let ordinal = 1; ; ordinal += 1) {
    const displayName = uploadDisplayNameFor(fileName, ordinal);
    if (
      !draftBody.includes(uploadingPlaceholderFor(displayName)) &&
      entriesFor(pendingUploads, scope, displayName).length === 0 &&
      entriesFor(receivedUploads, scope, displayName).length === 0
    ) {
      return displayName;
    }
  }
};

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
  displayName: string,
  markdown: Promise<string>,
): PendingUpload => {
  markdown.catch(() => undefined);
  const entry: PendingUpload = { markdown, order: nextUploadOrder };
  nextUploadOrder += 1;
  const key = pendingUploadKey(scope, displayName);
  pendingUploads.set(key, [...(pendingUploads.get(key) ?? []), entry]);
  return entry;
};

const releasePendingUpload = (
  scope: string,
  displayName: string,
  entry: PendingUpload,
): void => {
  const key = pendingUploadKey(scope, displayName);
  const remaining = (pendingUploads.get(key) ?? []).filter(
    (candidate) => candidate !== entry,
  );
  if (remaining.length === 0) pendingUploads.delete(key);
  else pendingUploads.set(key, remaining);
};

const recordReceivedUpload = (
  scope: string,
  displayName: string,
  entry: PendingUpload,
): void => {
  const key = pendingUploadKey(scope, displayName);
  const received = [...(receivedUploads.get(key) ?? [])];
  const insertAt = received.findIndex(
    (receivedEntry) => receivedEntry.order > entry.order,
  );
  if (insertAt === -1) received.push(entry);
  else received.splice(insertAt, 0, entry);
  receivedUploads.set(key, received);
};

export const registerPendingUploadBatch = (
  scope: string,
  displayNames: string[],
  upload: Promise<string>,
): (() => void) => {
  const entries = displayNames.map((displayName, index) => {
    receivedUploads.delete(pendingUploadKey(scope, displayName));
    const markdown = upload.then((rawResult) =>
      markdownFromUploadResult(
        rawResult,
        index,
        displayNames.length,
        displayName,
      ),
    );
    const entry = registerPendingUpload(scope, displayName, markdown);
    markdown.then(
      () => {
        if (entriesFor(pendingUploads, scope, displayName).includes(entry)) {
          recordReceivedUpload(scope, displayName, entry);
        }
      },
      () => undefined,
    );
    return { displayName, entry };
  });
  return () => {
    for (const { displayName, entry } of entries) {
      releasePendingUpload(scope, displayName, entry);
    }
  };
};

export type ClaimedPendingUploads = { resolve: () => Promise<string> };

export const claimPendingUploads = (
  scope: string,
  body: string,
): ClaimedPendingUploads => {
  const identities = [...body.matchAll(UPLOAD_PLACEHOLDER_PATTERN)].map(
    (match) => fileNameFromPlaceholderIdentifier(match[1] ?? ''),
  );
  const occurrenceByIdentity = new Map<string, number>();
  const totalOccurrencesByIdentity = new Map<string, number>();
  for (const identity of identities) {
    totalOccurrencesByIdentity.set(
      identity,
      (totalOccurrencesByIdentity.get(identity) ?? 0) + 1,
    );
  }
  const claimed: { displayName: string; entry: PendingUpload }[] = [];
  for (const identity of identities) {
    const occurrence = (occurrenceByIdentity.get(identity) ?? 0) + 1;
    occurrenceByIdentity.set(identity, occurrence);
    const hasExplicitEntry =
      entriesFor(pendingUploads, scope, identity).length > 0 ||
      entriesFor(receivedUploads, scope, identity).length > 0;
    const displayName = hasExplicitEntry
      ? identity
      : uploadDisplayNameFor(identity, occurrence);
    const registered = entriesFor(pendingUploads, scope, displayName);
    const received = entriesFor(receivedUploads, scope, displayName);
    if (registered.length === 0 && received.length === 0) {
      throw new PendingUploadFailedError(
        displayName,
        new Error(
          'the upload is no longer pending: remove its placeholder line and attach the image again',
        ),
      );
    }
    const candidates = registered.length > 0 ? registered : received;
    if (registered.length > (totalOccurrencesByIdentity.get(identity) ?? 0)) {
      throw new PendingUploadFailedError(
        displayName,
        new Error(
          'an earlier upload with this file name is still in progress or its placeholder was removed: wait for the uploads to finish, then send again',
        ),
      );
    }
    if (
      registered.length === 0 &&
      received.length > 1 &&
      (totalOccurrencesByIdentity.get(identity) ?? 0) < received.length
    ) {
      throw new PendingUploadFailedError(
        displayName,
        new Error(
          'an earlier upload with this file name is still in progress or its placeholder was removed: wait for the uploads to finish, then send again',
        ),
      );
    }
    const claimedCount = claimed.filter(
      (item) => item.displayName === displayName,
    ).length;
    if (claimedCount >= candidates.length) {
      throw new PendingUploadFailedError(
        displayName,
        new Error(
          'an earlier upload with this file name is still in progress or its placeholder was removed: wait for the uploads to finish, then send again',
        ),
      );
    }
    claimed.push({
      displayName,
      entry: candidates[claimedCount] as PendingUpload,
    });
  }
  return {
    resolve: async () => {
      const markdowns: string[] = [];
      for (const { displayName, entry } of claimed) {
        try {
          markdowns.push(await entry.markdown);
        } catch (cause) {
          throw new PendingUploadFailedError(displayName, cause);
        }
      }
      let occurrence = 0;
      return body.replace(
        UPLOAD_PLACEHOLDER_PATTERN,
        () => markdowns[occurrence++],
      );
    },
  };
};

type UploadResultItem = { status?: string; markdown?: string; error?: string };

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
    if (fileCount === 1) return rawResult;
    throw new Error(`Upload failed: ${fileName}`);
  }
  if (!Array.isArray(parsed)) {
    if (fileCount === 1) return rawResult;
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
