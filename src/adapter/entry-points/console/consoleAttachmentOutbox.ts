import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type {
  IssueAttachmentRepository,
  IssueAttachmentUploadResult,
} from '../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import type { ConsoleOperationResponse } from './consoleOperationApi';

export const SERVER_ATTACHMENT_URL_SCHEME = 'server-attachment:';
type AttachmentRecord = {
  id: string;
  issueOrPullRequestUrl: string;
  fileName: string;
  filePath: string;
  attempt: number;
  nextAttemptAt: number;
  markdown: string | null;
  permanent: boolean;
  finishedAt?: number;
  results?: IssueAttachmentUploadResult[];
};
type DeferredWrite = {
  id: string;
  path: '/api/comment' | '/api/triage' | '/api/review' | '/api/issuebody';
  body: Record<string, unknown>;
  attachmentIds: string[];
  attempt: number;
  nextAttemptAt: number;
};
type CompletedWrite = { id: string };
type Dependencies = {
  uploadAttachment: IssueAttachmentRepository['uploadAttachment'];
  executeWrite: (
    path: string,
    body: Record<string, unknown>,
  ) => Promise<ConsoleOperationResponse>;
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const errorCodeOf = (error: unknown): string | undefined =>
  isRecord(error) && typeof error.code === 'string' ? error.code : undefined;
const backoffMs = (attempt: number): number =>
  Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 3_600_000);
const PROCESS_DUE_UPLOAD_WAIT_MS = 1_000;
const placeholderPattern =
  /server-attachment:([0-9a-f-]+?)(?=\s*-->|[^0-9a-f-]|$)/g;
const pendingLinePattern =
  /\(attachment upload pending: ([^\n]+?); image will be attached later\)<!-- server-attachment:([0-9a-f-]+) -->/g;
const legacyPendingLinePattern =
  /\(attachment upload pending: ([^\n]+?); image will be attached later; server-attachment:([0-9a-f-]+)\)/g;
const isAttachmentRecord = (value: unknown): value is AttachmentRecord =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  typeof value.issueOrPullRequestUrl === 'string' &&
  typeof value.fileName === 'string' &&
  typeof value.filePath === 'string' &&
  typeof value.attempt === 'number' &&
  typeof value.nextAttemptAt === 'number' &&
  (typeof value.markdown === 'string' || value.markdown === null) &&
  typeof value.permanent === 'boolean';
const isDeferredWrite = (value: unknown): value is DeferredWrite =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  (value.path === '/api/comment' ||
    value.path === '/api/triage' ||
    value.path === '/api/review' ||
    value.path === '/api/issuebody') &&
  isRecord(value.body) &&
  Array.isArray(value.attachmentIds) &&
  value.attachmentIds.every((id) => typeof id === 'string') &&
  typeof value.attempt === 'number' &&
  typeof value.nextAttemptAt === 'number';
const isCompletedWrite = (value: unknown): value is CompletedWrite =>
  isRecord(value) && typeof value.id === 'string';
const isSuccess = (response: ConsoleOperationResponse): boolean =>
  response.statusCode >= 200 &&
  response.statusCode < 300 &&
  isRecord(response.body) &&
  response.body.ok !== false;
const isNotFound = (response: ConsoleOperationResponse): boolean =>
  response.statusCode === 404;
const isCommentNotFound = (response: ConsoleOperationResponse): boolean =>
  isNotFound(response) &&
  isRecord(response.body) &&
  response.body.error === 'comment not found';
const isReviewNotFound = (response: ConsoleOperationResponse): boolean =>
  isNotFound(response) &&
  isRecord(response.body) &&
  response.body.error === 'review not found';
const pendingNotice = (fileName: string): string =>
  `(attachment upload failed: ${fileName})`;

export class ConsoleAttachmentOutbox {
  private readonly directory: string;
  private readonly now: () => number;
  private readonly inlineUploadWaitMs: number;
  private readonly uploadInFlight = new Map<
    string,
    Promise<AttachmentRecord | null>
  >();
  private readonly backgroundUploads = new Set<Promise<unknown>>();
  private readonly writeInFlight = new Set<string>();
  private readonly heldWriteIds = new Set<string>();
  private processing: Promise<void> | null = null;
  private rerunRequested = false;
  private retryDependencies: Dependencies | null = null;
  public constructor(options: {
    directory: string;
    now?: () => number;
    inlineUploadWaitMs?: number;
  }) {
    this.directory = options.directory;
    this.now = options.now ?? Date.now;
    this.inlineUploadWaitMs = options.inlineUploadWaitMs ?? 10_000;
  }
  private attachmentDirectory(): string {
    return path.join(this.directory, 'attachments');
  }
  private writeDirectory(): string {
    return path.join(this.directory, 'writes');
  }
  private attachmentPath(id: string): string {
    return path.join(this.attachmentDirectory(), `${id}.json`);
  }
  private writePath(id: string): string {
    return path.join(this.writeDirectory(), `${id}.json`);
  }
  private completedWriteDirectory(): string {
    return path.join(this.directory, 'completed-writes');
  }
  private completedWritePath(id: string): string {
    return path.join(this.completedWriteDirectory(), `${id}.json`);
  }
  private async atomicWrite(filePath: string, value: unknown): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporaryPath, JSON.stringify(value), { mode: 0o600 });
      await fs.rename(temporaryPath, filePath);
    } catch (error) {
      await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }
  private async readEntry<T>(
    filePath: string,
    valid: (value: unknown) => value is T,
  ): Promise<T | null> {
    try {
      const value: unknown = JSON.parse(await fs.readFile(filePath, 'utf8'));
      if (valid(value)) return value;
      throw new Error('invalid outbox entry');
    } catch (error) {
      if (errorCodeOf(error) !== 'ENOENT')
        console.error(
          '[console-attachment-outbox] ignored unreadable entry:',
          filePath,
          error,
        );
      return null;
    }
  }
  private async listEntries<T>(
    directory: string,
    valid: (value: unknown) => value is T,
  ): Promise<T[]> {
    let names: string[];
    try {
      names = await fs.readdir(directory);
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT') return [];
      console.error(
        '[console-attachment-outbox] failed to list entries:',
        directory,
        error,
      );
      return [];
    }
    const entries: T[] = [];
    for (const name of names.filter((candidate) =>
      candidate.endsWith('.json'),
    )) {
      const entry = await this.readEntry(path.join(directory, name), valid);
      if (entry !== null) entries.push(entry);
    }
    return entries;
  }
  private attachments(): Promise<AttachmentRecord[]> {
    return this.listEntries(this.attachmentDirectory(), isAttachmentRecord);
  }
  private writes(): Promise<DeferredWrite[]> {
    return this.listEntries(this.writeDirectory(), isDeferredWrite);
  }
  private async removeAttachment(attachment: AttachmentRecord): Promise<void> {
    await fs.rm(attachment.filePath, { force: true });
  }
  private async removeExpiredAttachments(
    attachments: AttachmentRecord[],
    writes: DeferredWrite[],
  ): Promise<void> {
    const referencedIds = new Set(
      writes.flatMap((write) => write.attachmentIds),
    );
    const expiration = this.now() - 7 * 24 * 60 * 60 * 1000;
    for (const attachment of attachments) {
      if (attachment.markdown === null) continue;
      if (attachment.finishedAt === undefined) {
        attachment.finishedAt = this.now();
        await this.atomicWrite(this.attachmentPath(attachment.id), attachment);
        continue;
      }
      if (
        attachment.finishedAt <= expiration &&
        !referencedIds.has(attachment.id)
      ) {
        await this.removeAttachment(attachment);
        await fs.rm(this.attachmentPath(attachment.id), { force: true });
      }
    }
  }
  public async readAttachment(
    id: string,
  ): Promise<{ content: Buffer; contentType: string } | null> {
    if (!/^[0-9a-f-]+$/i.test(id)) return null;
    const attachment = await this.readEntry(
      this.attachmentPath(id),
      isAttachmentRecord,
    );
    if (attachment === null) return null;
    try {
      const extension = path.extname(attachment.fileName).toLowerCase();
      const contentTypeByExtension: Record<string, string> = {
        '.gif': 'image/gif',
        '.jpeg': 'image/jpeg',
        '.jpg': 'image/jpeg',
        '.png': 'image/png',
        '.svg': 'image/svg+xml',
        '.webp': 'image/webp',
        '.mp4': 'video/mp4',
        '.webm': 'video/webm',
      };
      return {
        content: await fs.readFile(attachment.filePath),
        contentType:
          contentTypeByExtension[extension] ?? 'application/octet-stream',
      };
    } catch (error) {
      if (errorCodeOf(error) !== 'ENOENT')
        console.error(
          '[console-attachment-outbox] failed to read attachment:',
          id,
          error,
        );
      return null;
    }
  }
  private async persistAttachment(input: {
    issueOrPullRequestUrl: string;
    fileName: string;
    content: Uint8Array;
  }): Promise<AttachmentRecord> {
    const id = randomUUID();
    const filePath = path.join(this.directory, 'data', id);
    await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
    await fs.writeFile(temporaryPath, input.content, { mode: 0o600 });
    await fs.rename(temporaryPath, filePath);
    const record: AttachmentRecord = {
      id,
      issueOrPullRequestUrl: input.issueOrPullRequestUrl,
      fileName: input.fileName,
      filePath,
      attempt: 0,
      nextAttemptAt: this.now(),
      markdown: null,
      permanent: false,
    };
    await this.atomicWrite(this.attachmentPath(id), record);
    return record;
  }
  private processAttachment(
    id: string,
    uploadAttachment: IssueAttachmentRepository['uploadAttachment'],
    knownAttachment?: AttachmentRecord,
    knownContent?: Uint8Array,
  ): Promise<AttachmentRecord | null> {
    const existingUpload = this.uploadInFlight.get(id);
    if (existingUpload !== undefined) return existingUpload;
    const upload = (async (): Promise<AttachmentRecord | null> => {
      const attachment =
        knownAttachment ??
        (await this.readEntry(this.attachmentPath(id), isAttachmentRecord));
      if (attachment === null || attachment.markdown !== null)
        return attachment;
      if (
        knownAttachment === undefined &&
        attachment.nextAttemptAt > this.now()
      )
        return attachment;
      try {
        const raw = await uploadAttachment({
          issueOrPullRequestUrl: attachment.issueOrPullRequestUrl,
          files: [
            {
              fileName: attachment.fileName,
              content: knownContent ?? (await fs.readFile(attachment.filePath)),
            },
          ],
        });
        const results =
          typeof raw === 'string'
            ? [
                {
                  fileName: attachment.fileName,
                  status: 'uploaded' as const,
                  markdown: raw,
                },
              ]
            : raw;
        const uploaded = results.find((result) => result.status === 'uploaded');
        if (uploaded?.status === 'uploaded') {
          attachment.markdown = uploaded.markdown;
          attachment.results = results;
          attachment.nextAttemptAt = Number.MAX_SAFE_INTEGER;
          attachment.finishedAt = this.now();
        } else {
          const failed = results[0];
          attachment.results = results;
          attachment.attempt += 1;
          attachment.permanent =
            failed?.status === 'failed' && failed.permanent === true;
          if (attachment.permanent) {
            attachment.markdown = `(attachment upload failed: ${attachment.fileName})`;
            attachment.nextAttemptAt = Number.MAX_SAFE_INTEGER;
            attachment.finishedAt = this.now();
          } else {
            attachment.nextAttemptAt = Math.max(
              failed?.status === 'failed'
                ? (failed.retryNotBeforeEpochMs ?? 0)
                : 0,
              this.now() + backoffMs(attachment.attempt),
            );
          }
          console.error(
            '[console-attachment-outbox] attachment upload failed:',
            { id, fileName: attachment.fileName },
            failed,
          );
        }
      } catch (error) {
        attachment.attempt += 1;
        attachment.nextAttemptAt = this.now() + backoffMs(attachment.attempt);
        console.error(
          '[console-attachment-outbox] attachment upload failed:',
          { id, fileName: attachment.fileName },
          error,
        );
      }
      await this.atomicWrite(this.attachmentPath(id), attachment);
      if (attachment.markdown !== null && this.retryDependencies !== null)
        void this.processDue(this.retryDependencies).catch((error) =>
          console.error(
            '[console-attachment-outbox] deferred pass failed:',
            error,
          ),
        );
      return attachment;
    })();
    this.uploadInFlight.set(id, upload);
    upload.then(
      () => {
        if (this.uploadInFlight.get(id) === upload)
          this.uploadInFlight.delete(id);
      },
      () => {
        if (this.uploadInFlight.get(id) === upload)
          this.uploadInFlight.delete(id);
      },
    );
    return upload;
  }
  private replacePlaceholders(
    value: unknown,
    byId: Map<string, AttachmentRecord>,
  ): unknown {
    if (typeof value === 'string')
      return value
        .replace(pendingLinePattern, (match, fileName: string, id: string) => {
          const attachment = byId.get(id);
          return attachment === undefined
            ? pendingNotice(fileName)
            : (attachment.markdown ?? match);
        })
        .replace(
          legacyPendingLinePattern,
          (match, fileName: string, id: string) => {
            const attachment = byId.get(id);
            return attachment === undefined
              ? pendingNotice(fileName)
              : (attachment.markdown ?? match);
          },
        )
        .replace(
          /!?\[[^\]]+\]\(server-attachment:([0-9a-f-]+?)(?:\s*-->)?\)/g,
          (match, id: string) => {
            const markdown = byId.get(id)?.markdown;
            if (
              match.includes('-->') &&
              markdown !== undefined &&
              markdown !== null
            )
              return markdown.match(/\]\(([^)]+)\)/)?.[1] ?? markdown;
            if (markdown?.startsWith('(attachment upload failed:'))
              return markdown;
            return match;
          },
        )
        .replace(placeholderPattern, (match, id: string) => {
          const markdown = byId.get(id)?.markdown;
          const url = markdown?.match(/\]\(([^)]+)\)/)?.[1] ?? markdown;
          return url === undefined || url === null ? match : url;
        });
    if (Array.isArray(value))
      return value.map((entry) => this.replacePlaceholders(entry, byId));
    if (isRecord(value))
      return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [
          key,
          this.replacePlaceholders(entry, byId),
        ]),
      );
    return value;
  }
  private async processWrite(
    write: DeferredWrite,
    byId: Map<string, AttachmentRecord>,
    dependencies: Dependencies,
  ): Promise<void> {
    if (this.writeInFlight.has(write.id)) return;
    this.writeInFlight.add(write.id);
    try {
      const completed = await this.readEntry(
        this.completedWritePath(write.id),
        isCompletedWrite,
      );
      if (completed !== null) {
        await fs.rm(this.writePath(write.id), { force: true });
        const remaining = (await this.writes()).flatMap(
          (candidate) => candidate.attachmentIds,
        );
        for (const id of write.attachmentIds) {
          const attachment = byId.get(id);
          if (attachment && !attachment.permanent && !remaining.includes(id))
            await this.removeAttachment(attachment);
        }
        return;
      }
      const replacedValue = this.replacePlaceholders(write.body, byId);
      if (!isRecord(replacedValue)) return;
      const replacedBody = {
        ...replacedValue,
        attachmentIds: write.attachmentIds,
      };
      const response = await dependencies.executeWrite(
        write.path,
        replacedBody,
      );
      if (isSuccess(response)) {
        await this.atomicWrite(this.completedWritePath(write.id), {
          id: write.id,
        });
        await fs.rm(this.writePath(write.id), { force: true });
        const remaining = (await this.writes()).flatMap(
          (candidate) => candidate.attachmentIds,
        );
        for (const id of write.attachmentIds) {
          const attachment = byId.get(id);
          if (attachment && !attachment.permanent && !remaining.includes(id))
            await this.removeAttachment(attachment);
        }
      } else if (
        write.path === '/api/comment' &&
        isCommentNotFound(response) &&
        typeof write.body.commentId === 'number'
      ) {
        await this.atomicWrite(this.completedWritePath(write.id), {
          id: write.id,
        });
        await fs.rm(this.writePath(write.id), { force: true });
      } else if (
        write.path === '/api/review' &&
        isReviewNotFound(response) &&
        typeof write.body.reviewId === 'number'
      ) {
        await this.atomicWrite(this.completedWritePath(write.id), {
          id: write.id,
        });
        await fs.rm(this.writePath(write.id), { force: true });
      } else if (
        (write.path === '/api/comment' &&
          isCommentNotFound(response) &&
          typeof write.body.commentId !== 'number') ||
        (write.path === '/api/review' &&
          isReviewNotFound(response) &&
          typeof write.body.reviewId !== 'number')
      ) {
        write.attempt += 1;
        if (write.attempt >= 10) {
          await this.atomicWrite(this.completedWritePath(write.id), {
            id: write.id,
          });
          await fs.rm(this.writePath(write.id), { force: true });
        } else {
          write.nextAttemptAt = this.now() + backoffMs(write.attempt);
          await this.atomicWrite(this.writePath(write.id), write);
        }
      } else {
        write.attempt += 1;
        write.nextAttemptAt = this.now() + backoffMs(write.attempt);
        if (isRecord(response.body) && response.body.commentPosted === true)
          delete write.body.commentBody;
        await this.atomicWrite(this.writePath(write.id), write);
        console.error(
          '[console-attachment-outbox] deferred write failed:',
          { id: write.id, path: write.path },
          response,
        );
      }
    } catch (error) {
      write.attempt += 1;
      write.nextAttemptAt = this.now() + backoffMs(write.attempt);
      await this.atomicWrite(this.writePath(write.id), write);
      console.error(
        '[console-attachment-outbox] deferred write failed:',
        { id: write.id, path: write.path },
        error,
      );
    } finally {
      this.writeInFlight.delete(write.id);
    }
  }
  public processDue(dependencies: Dependencies): Promise<void> {
    this.retryDependencies = dependencies;
    if (this.processing !== null) {
      this.rerunRequested = true;
      return this.processing;
    }
    this.processing = (async () => {
      const attachments = await this.attachments();
      const uploads = attachments
        .filter(
          (entry) =>
            entry.markdown === null && entry.nextAttemptAt <= this.now(),
        )
        .map((entry) =>
          this.processAttachment(entry.id, dependencies.uploadAttachment),
        );
      const processReadyWrites = async (): Promise<void> => {
        const current = await this.attachments();
        const byId = new Map(current.map((entry) => [entry.id, entry]));
        const writes = await this.writes();
        await Promise.all(
          writes
            .filter(
              (write) =>
                !this.heldWriteIds.has(write.id) &&
                write.nextAttemptAt <= this.now() &&
                write.attachmentIds.every((id) => {
                  const attachment = byId.get(id);
                  return (
                    (attachment !== undefined &&
                      attachment.markdown !== null) ||
                    (attachment === undefined &&
                      (typeof write.body.body === 'string' ||
                        typeof write.body.commentBody === 'string') &&
                      JSON.stringify(write.body).includes(
                        `server-attachment:${id}`,
                      ))
                  );
                }),
            )
            .map((write) => this.processWrite(write, byId, dependencies)),
        );
      };
      await processReadyWrites();
      await Promise.all(
        uploads.map(async (upload) => {
          await Promise.race([
            upload,
            new Promise<null>((resolve) =>
              setTimeout(resolve, PROCESS_DUE_UPLOAD_WAIT_MS),
            ),
          ]);
          await processReadyWrites();
        }),
      );
      await this.removeExpiredAttachments(
        await this.attachments(),
        await this.writes(),
      );
    })().finally(() => {
      this.processing = null;
      if (this.rerunRequested) {
        this.rerunRequested = false;
        void this.processDue(dependencies).catch((error) =>
          console.error(
            '[console-attachment-outbox] deferred pass failed:',
            error,
          ),
        );
      }
    });
    return this.processing;
  }
  public async storeUpload(
    input: {
      issueOrPullRequestUrl: string;
      fileName: string;
      content: Uint8Array;
    },
    uploadAttachment: IssueAttachmentRepository['uploadAttachment'],
  ): Promise<{
    markdown: string;
    uploaded: boolean;
    permanent: boolean;
    results: IssueAttachmentUploadResult[];
  }> {
    const attachment = await this.persistAttachment(input);
    const upload = this.processAttachment(
      attachment.id,
      uploadAttachment,
      attachment,
      input.content,
    );
    this.backgroundUploads.add(upload);
    void upload.finally(() => this.backgroundUploads.delete(upload));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome =
      this.inlineUploadWaitMs === 0
        ? null
        : await Promise.race([
            upload,
            new Promise<null>((resolve) => {
              timer = setTimeout(() => resolve(null), this.inlineUploadWaitMs);
            }),
          ]);
    if (timer !== undefined) clearTimeout(timer);
    if (this.inlineUploadWaitMs === 0) {
      const markdown = `(attachment upload pending: ${input.fileName}; image will be attached later)<!-- ${SERVER_ATTACHMENT_URL_SCHEME}${attachment.id} -->`;
      return { markdown, uploaded: false, permanent: false, results: [] };
    }
    const current =
      outcome ??
      (await this.readEntry(
        this.attachmentPath(attachment.id),
        isAttachmentRecord,
      ));
    if (outcome?.permanent === true) {
      await this.removeAttachment(outcome);
      return {
        markdown: '',
        uploaded: false,
        permanent: true,
        results: outcome.results ?? [],
      };
    }
    if (outcome?.markdown !== null && outcome !== null) {
      await this.removeAttachment(outcome);
      return {
        markdown: outcome.markdown,
        uploaded: true,
        permanent: false,
        results: outcome.results ?? [],
      };
    }
    const markdown = `(attachment upload pending: ${input.fileName}; image will be attached later)<!-- ${SERVER_ATTACHMENT_URL_SCHEME}${attachment.id} -->`;
    return {
      markdown,
      uploaded: false,
      permanent: current?.permanent === true,
      results: current?.results ?? [],
    };
  }
  public async deferWrite(
    pathName: DeferredWrite['path'],
    body: Record<string, unknown>,
    attachmentIds: string[],
  ): Promise<string> {
    const id = randomUUID();
    const storedBody = { ...body };
    delete storedBody.actionId;
    await this.atomicWrite(this.writePath(id), {
      id,
      path: pathName,
      body: storedBody,
      attachmentIds,
      attempt: 0,
      nextAttemptAt: this.now(),
    });
    if (this.retryDependencies !== null)
      void this.processDue(this.retryDependencies).catch((error) =>
        console.error(
          '[console-attachment-outbox] deferred pass failed:',
          error,
        ),
      );
    return id;
  }
  public async holdWrite(
    pathName: DeferredWrite['path'],
    body: Record<string, unknown>,
    attachmentIds: string[],
  ): Promise<string> {
    const id = randomUUID();
    this.heldWriteIds.add(id);
    const storedBody = { ...body };
    delete storedBody.actionId;
    await this.atomicWrite(this.writePath(id), {
      id,
      path: pathName,
      body: storedBody,
      attachmentIds,
      attempt: 0,
      nextAttemptAt: this.now(),
    });
    return id;
  }
  public async releaseWrite(id: string): Promise<void> {
    this.heldWriteIds.delete(id);
    if (this.retryDependencies !== null)
      void this.processDue(this.retryDependencies).catch((error) =>
        console.error(
          '[console-attachment-outbox] deferred pass failed:',
          error,
        ),
      );
  }
  public async discardWrite(id: string): Promise<void> {
    this.heldWriteIds.delete(id);
    await fs.rm(this.writePath(id), { force: true });
  }
  public async deferCommentBodyUpdate(input: {
    issueUrl: string;
    commentId?: number;
    commentKind?: 'issue' | 'review';
    body: string;
    attachmentIds: string[];
  }): Promise<void> {
    await this.deferWrite(
      '/api/comment',
      {
        issueUrl: input.issueUrl,
        ...(input.commentId === undefined
          ? {}
          : { commentId: input.commentId }),
        ...(input.commentKind === undefined
          ? {}
          : { commentKind: input.commentKind }),
        commentBodyUpdateFromOutbox: true,
        body: input.body,
      },
      input.attachmentIds,
    );
  }
  public async markdownFor(id: string): Promise<string | null> {
    const normalizedId = id.replace(/\s*-->\s*$/, '');
    return (
      (
        await this.readEntry(
          this.attachmentPath(normalizedId),
          isAttachmentRecord,
        )
      )?.markdown ?? null
    );
  }
  public async referencedIds(text: string): Promise<string[]> {
    return [...text.matchAll(placeholderPattern)].map((match) => match[1]);
  }
  public async knownReferencedIds(text: string): Promise<string[]> {
    const ids = await this.referencedIds(text);
    const known = new Set(
      (await this.attachments()).map((attachment) => attachment.id),
    );
    return ids.filter((id) => known.has(id));
  }
  public async resolveText(
    text: string,
  ): Promise<{ ids: string[]; pending: boolean; text: string }> {
    const ids = await this.referencedIds(text);
    const byId = new Map(
      (await this.attachments()).map((entry) => [entry.id, entry]),
    );
    const pending = ids.some((id) => {
      const attachment = byId.get(id);
      return attachment?.markdown === null;
    });
    const resolved = this.replacePlaceholders(text, byId);
    return {
      ids,
      pending,
      text: typeof resolved === 'string' ? resolved : text,
    };
  }
  public async resolveTextAfterUploads(
    text: string,
    waitMs: number,
  ): Promise<{ ids: string[]; pending: boolean; text: string }> {
    const ids = await this.referencedIds(text);
    const uploadsSettled = Promise.allSettled(
      ids.flatMap((id) => {
        const upload = this.uploadInFlight.get(id);
        return upload === undefined ? [] : [upload];
      }),
    );
    await Promise.race([
      uploadsSettled,
      new Promise<void>((resolve) => setTimeout(resolve, waitMs)),
    ]);
    return this.resolveText(text);
  }
}

export const startConsoleAttachmentOutboxRetries = (
  outbox: ConsoleAttachmentOutbox,
  dependencies: Dependencies,
  intervalMs = 30_000,
): (() => void) => {
  const timer = setInterval(() => {
    void outbox
      .processDue(dependencies)
      .catch((error) =>
        console.error('[console-attachment-outbox] retry pass failed:', error),
      );
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
};
