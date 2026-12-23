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
};

type DeferredWrite = {
  id: string;
  path: '/api/comment' | '/api/triage' | '/api/review';
  body: Record<string, unknown>;
  attachmentIds: string[];
  attempt: number;
  nextAttemptAt: number;
};

type OutboxState = { attachments: AttachmentRecord[]; writes: DeferredWrite[] };

type UploadOutcome = {
  result: IssueAttachmentUploadResult;
  attachment: AttachmentRecord;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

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
    value.path === '/api/review') &&
  isRecord(value.body) &&
  Array.isArray(value.attachmentIds) &&
  value.attachmentIds.every((id) => typeof id === 'string') &&
  typeof value.attempt === 'number' &&
  typeof value.nextAttemptAt === 'number';

const errorCodeOf = (error: unknown): string | undefined =>
  isRecord(error) && typeof error.code === 'string' ? error.code : undefined;

const isSuccess = (response: ConsoleOperationResponse): boolean =>
  response.statusCode >= 200 &&
  response.statusCode < 300 &&
  isRecord(response.body) &&
  response.body.ok !== false;

const backoffMs = (attempt: number): number =>
  Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 3_600_000);

const placeholderPattern = /server-attachment:([0-9a-f-]+)/g;

export class ConsoleAttachmentOutbox {
  private readonly directory: string;
  private readonly now: () => number;
  private readonly inlineUploadWaitMs: number;
  private processing: Promise<void> | null = null;

  public constructor(options: {
    directory: string;
    now?: () => number;
    inlineUploadWaitMs?: number;
  }) {
    this.directory = options.directory;
    this.now = options.now ?? Date.now;
    this.inlineUploadWaitMs = options.inlineUploadWaitMs ?? 10_000;
  }

  private statePath(): string {
    return path.join(this.directory, 'state.json');
  }
  private dataDirectory(): string {
    return path.join(this.directory, 'data');
  }

  private async readState(): Promise<OutboxState> {
    try {
      const parsed: unknown = JSON.parse(
        await fs.readFile(this.statePath(), 'utf8'),
      );
      if (
        !isRecord(parsed) ||
        !Array.isArray(parsed.attachments) ||
        !Array.isArray(parsed.writes)
      ) {
        throw new Error('invalid attachment outbox state');
      }
      const attachments = parsed.attachments.filter(isAttachmentRecord);
      const writes = parsed.writes.filter(isDeferredWrite);
      if (
        attachments.length !== parsed.attachments.length ||
        writes.length !== parsed.writes.length
      ) {
        console.error(
          '[console-attachment-outbox] ignored corrupt outbox entries:',
          {
            attachments: parsed.attachments.length - attachments.length,
            writes: parsed.writes.length - writes.length,
          },
        );
      }
      return { attachments, writes };
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT')
        return { attachments: [], writes: [] };
      console.error('[console-attachment-outbox] failed to read state:', error);
      return { attachments: [], writes: [] };
    }
  }

  private async writeState(state: OutboxState): Promise<void> {
    await fs.mkdir(this.dataDirectory(), { recursive: true, mode: 0o700 });
    const temporaryPath = `${this.statePath()}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporaryPath, JSON.stringify(state), { mode: 0o600 });
      await fs.rename(temporaryPath, this.statePath());
    } catch (error) {
      console.error(
        '[console-attachment-outbox] failed to persist state:',
        error,
      );
      await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  private async persistAttachment(input: {
    issueOrPullRequestUrl: string;
    fileName: string;
    content: Uint8Array;
  }): Promise<AttachmentRecord> {
    const id = randomUUID();
    const filePath = path.join(this.dataDirectory(), id);
    await fs.mkdir(this.dataDirectory(), { recursive: true, mode: 0o700 });
    const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
    await fs.writeFile(temporaryPath, input.content, { mode: 0o600 });
    await fs.rename(temporaryPath, filePath);
    const attachment: AttachmentRecord = {
      id,
      issueOrPullRequestUrl: input.issueOrPullRequestUrl,
      fileName: input.fileName,
      filePath,
      attempt: 0,
      nextAttemptAt: this.now(),
      markdown: null,
      permanent: false,
    };
    const state = await this.readState();
    state.attachments.push(attachment);
    await this.writeState(state);
    return attachment;
  }

  private async uploadOne(
    attachment: AttachmentRecord,
    uploadAttachment: IssueAttachmentRepository['uploadAttachment'],
  ): Promise<UploadOutcome> {
    const content = await fs.readFile(attachment.filePath);
    const raw = await uploadAttachment({
      issueOrPullRequestUrl: attachment.issueOrPullRequestUrl,
      fileName: attachment.fileName,
      content,
    });
    const result =
      typeof raw === 'string'
        ? {
            fileName: attachment.fileName,
            status: 'uploaded' as const,
            markdown: raw,
          }
        : (raw[0] ?? {
            fileName: attachment.fileName,
            status: 'failed' as const,
            error: 'attachment upload returned no result',
            permanent: false,
          });
    return { result, attachment };
  }

  private async processUpload(
    attachment: AttachmentRecord,
    uploadAttachment: IssueAttachmentRepository['uploadAttachment'],
    state: OutboxState,
  ): Promise<string | null> {
    try {
      const outcome = await this.uploadOne(attachment, uploadAttachment);
      if (outcome.result.status === 'uploaded') {
        attachment.markdown = outcome.result.markdown;
        attachment.nextAttemptAt = Number.POSITIVE_INFINITY;
        await this.writeState(state);
        return outcome.result.markdown;
      }
      if (outcome.result.permanent) {
        attachment.permanent = true;
        state.attachments = state.attachments.filter(
          (candidate) => candidate.id !== attachment.id,
        );
        await fs.rm(attachment.filePath, { force: true });
        await this.writeState(state);
        return null;
      }
      attachment.attempt += 1;
      attachment.nextAttemptAt = Math.max(
        outcome.result.retryNotBeforeEpochMs ?? 0,
        this.now() + backoffMs(attachment.attempt),
      );
      await this.writeState(state);
    } catch (error) {
      attachment.attempt += 1;
      attachment.nextAttemptAt = this.now() + backoffMs(attachment.attempt);
      await this.writeState(state);
      console.error(
        '[console-attachment-outbox] attachment upload failed:',
        { id: attachment.id, fileName: attachment.fileName },
        error,
      );
    }
    return null;
  }

  private async processDueUnlocked(dependencies: {
    uploadAttachment: IssueAttachmentRepository['uploadAttachment'];
    executeWrite: (
      path: string,
      body: Record<string, unknown>,
    ) => Promise<ConsoleOperationResponse>;
  }): Promise<void> {
    const state = await this.readState();
    const due = state.attachments.filter(
      (attachment) =>
        attachment.markdown === null &&
        !attachment.permanent &&
        attachment.nextAttemptAt <= this.now(),
    );
    for (const attachment of due)
      await this.processUpload(
        attachment,
        dependencies.uploadAttachment,
        state,
      );
    const byId = new Map(
      state.attachments.map((attachment) => [attachment.id, attachment]),
    );
    for (const write of [...state.writes]) {
      if (write.nextAttemptAt > this.now()) continue;
      const attachments = write.attachmentIds.map((id) => byId.get(id));
      if (
        attachments.some(
          (attachment) =>
            attachment === undefined || attachment.markdown === null,
        )
      )
        continue;
      const clonedBody: unknown = JSON.parse(JSON.stringify(write.body));
      if (!isRecord(clonedBody)) continue;
      const replacedBody = clonedBody;
      const replace = (value: unknown): unknown =>
        typeof value === 'string'
          ? value.replace(placeholderPattern, (match, id: string) => {
              const markdown = byId.get(id)?.markdown;
              const url =
                markdown === null || markdown === undefined
                  ? undefined
                  : (markdown.match(/\]\(([^)]+)\)/)?.[1] ?? markdown);
              return url === undefined
                ? match
                : match.replace(`${SERVER_ATTACHMENT_URL_SCHEME}${id}`, url);
            })
          : value;
      for (const [key, value] of Object.entries(replacedBody))
        replacedBody[key] = replace(value);
      try {
        const response = await dependencies.executeWrite(
          write.path,
          replacedBody,
        );
        if (isSuccess(response)) {
          state.writes = state.writes.filter(
            (candidate) => candidate.id !== write.id,
          );
          const used = new Set(write.attachmentIds);
          const remaining = state.writes.flatMap(
            (candidate) => candidate.attachmentIds,
          );
          for (const id of used)
            if (!remaining.includes(id)) {
              const attachment = byId.get(id);
              if (attachment) {
                state.attachments = state.attachments.filter(
                  (candidate) => candidate.id !== id,
                );
                await fs.rm(attachment.filePath, { force: true });
              }
            }
          await this.writeState(state);
        } else {
          write.attempt += 1;
          write.nextAttemptAt = this.now() + backoffMs(write.attempt);
          if (isRecord(response.body) && response.body.commentPosted === true)
            delete write.body.commentBody;
          await this.writeState(state);
        }
      } catch (error) {
        write.attempt += 1;
        write.nextAttemptAt = this.now() + backoffMs(write.attempt);
        console.error(
          '[console-attachment-outbox] deferred write failed:',
          { id: write.id, path: write.path },
          error,
        );
        await this.writeState(state);
      }
    }
  }

  public processDue(dependencies: {
    uploadAttachment: IssueAttachmentRepository['uploadAttachment'];
    executeWrite: (
      path: string,
      body: Record<string, unknown>,
    ) => Promise<ConsoleOperationResponse>;
  }): Promise<void> {
    if (this.processing !== null) return this.processing;
    this.processing = (async () => {
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
      let lock: Awaited<ReturnType<typeof fs.open>>;
      try {
        lock = await fs.open(path.join(this.directory, 'process.lock'), 'wx');
      } catch (error) {
        if (errorCodeOf(error) === 'EEXIST') return;
        throw error;
      }
      try {
        await this.processDueUnlocked(dependencies);
      } finally {
        await lock.close();
        await fs.rm(path.join(this.directory, 'process.lock'), { force: true });
      }
    })().finally(() => {
      this.processing = null;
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
  ): Promise<{ markdown: string; uploaded: boolean; permanent: boolean }> {
    const attachment = await this.persistAttachment(input);
    const upload = this.processUpload(
      attachment,
      uploadAttachment,
      await this.readState(),
    );
    const inlineMarkdown =
      this.inlineUploadWaitMs === 0
        ? await upload
        : await Promise.race([
            upload,
            new Promise<null>((resolve) =>
              setTimeout(() => resolve(null), this.inlineUploadWaitMs),
            ),
          ]);
    const state = await this.readState();
    const current = state.attachments.find(
      (candidate) => candidate.id === attachment.id,
    );
    if (inlineMarkdown !== null && inlineMarkdown !== undefined) {
      await fs.rm(attachment.filePath, { force: true });
      state.attachments = state.attachments.filter(
        (candidate) => candidate.id !== attachment.id,
      );
      await this.writeState(state);
      return { markdown: inlineMarkdown, uploaded: true, permanent: false };
    }
    if (current?.markdown !== null && current !== undefined) {
      await fs.rm(current.filePath, { force: true });
      state.attachments = state.attachments.filter(
        (candidate) => candidate.id !== attachment.id,
      );
      await this.writeState(state);
      return { markdown: current.markdown, uploaded: true, permanent: false };
    }
    const markdown = `${input.fileName.match(/\.(png|jpe?g|gif|webp|svg)$/i) ? '!' : ''}[${input.fileName}](${SERVER_ATTACHMENT_URL_SCHEME}${attachment.id})`;
    return { markdown, uploaded: false, permanent: current === undefined };
  }

  public async deferWrite(
    pathName: '/api/comment' | '/api/triage' | '/api/review',
    body: Record<string, unknown>,
    attachmentIds: string[],
  ): Promise<void> {
    const state = await this.readState();
    state.writes.push({
      id: randomUUID(),
      path: pathName,
      body: { ...body, actionId: undefined },
      attachmentIds,
      attempt: 0,
      nextAttemptAt: this.now(),
    });
    for (const write of state.writes)
      if (write.body.actionId === undefined) delete write.body.actionId;
    await this.writeState(state);
  }

  public async markdownFor(id: string): Promise<string | null> {
    const state = await this.readState();
    return (
      state.attachments.find((attachment) => attachment.id === id)?.markdown ??
      null
    );
  }

  public async referencedIds(text: string): Promise<string[]> {
    return [...text.matchAll(placeholderPattern)].map((match) => match[1]);
  }

  public async resolveText(
    text: string,
  ): Promise<{ ids: string[]; pending: boolean; text: string }> {
    const ids = await this.referencedIds(text);
    const state = await this.readState();
    let pending = false;
    const resolved = text.replace(placeholderPattern, (match, id: string) => {
      const attachment = state.attachments.find(
        (candidate) => candidate.id === id,
      );
      if (attachment?.markdown === null || attachment === undefined) {
        pending = true;
        return match;
      }
      const url =
        attachment.markdown.match(/\]\(([^)]+)\)/)?.[1] ?? attachment.markdown;
      return match.replace(`${SERVER_ATTACHMENT_URL_SCHEME}${id}`, url);
    });
    return { ids, pending, text: resolved };
  }
}

export const startConsoleAttachmentOutboxRetries = (
  outbox: ConsoleAttachmentOutbox,
  dependencies: {
    uploadAttachment: IssueAttachmentRepository['uploadAttachment'];
    executeWrite: (
      path: string,
      body: Record<string, unknown>,
    ) => Promise<ConsoleOperationResponse>;
  },
  intervalMs = 30_000,
): (() => void) => {
  const timer = setInterval(() => {
    void outbox.processDue(dependencies);
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
};
