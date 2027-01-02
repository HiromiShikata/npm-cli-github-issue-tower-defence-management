import { createHash, randomUUID } from 'node:crypto';
import {
  appendFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';

export const CONSOLE_ATTACHMENT_CHUNK_SIZE_BYTES = 256 * 1024;
export const CONSOLE_ATTACHMENT_CHUNK_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000;

type ChunkMetadata = {
  uploadKeyHash: string;
  totalBytes: number;
  fileName: string;
  issueOrPullRequestUrl: string;
  receivedBytes: number;
  updatedAt: number;
  result: unknown;
};

export type ConsoleAttachmentChunkStatus = {
  receivedBytes: number;
  result: unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const keyHashOf = (uploadKey: string): string =>
  createHash('sha256').update(uploadKey).digest('hex');

export class ConsoleAttachmentChunkStore {
  private readonly directory: string;
  private readonly now: () => number;
  private readonly locks = new Map<string, Promise<void>>();

  public constructor(options: { directory: string; now?: () => number }) {
    this.directory = options.directory;
    this.now = options.now ?? Date.now;
  }

  private metadataPath(keyHash: string): string {
    return join(this.directory, `${keyHash}.json`);
  }

  private contentPath(keyHash: string): string {
    return join(this.directory, `${keyHash}.part`);
  }

  private async writeMetadata(
    keyHash: string,
    metadata: ChunkMetadata,
  ): Promise<void> {
    const temporaryPath = join(
      this.directory,
      `${keyHash}.${randomUUID()}.tmp`,
    );
    await writeFile(temporaryPath, JSON.stringify(metadata), { mode: 0o600 });
    await rename(temporaryPath, this.metadataPath(keyHash));
  }

  private async readMetadata(keyHash: string): Promise<ChunkMetadata | null> {
    try {
      const value: unknown = JSON.parse(
        await readFile(this.metadataPath(keyHash), 'utf8'),
      );
      if (
        !isRecord(value) ||
        typeof value.uploadKeyHash !== 'string' ||
        typeof value.totalBytes !== 'number' ||
        typeof value.fileName !== 'string' ||
        typeof value.issueOrPullRequestUrl !== 'string' ||
        typeof value.receivedBytes !== 'number' ||
        typeof value.updatedAt !== 'number'
      ) {
        throw new Error('invalid attachment chunk metadata');
      }
      return {
        uploadKeyHash: value.uploadKeyHash,
        totalBytes: value.totalBytes,
        fileName: value.fileName,
        issueOrPullRequestUrl: value.issueOrPullRequestUrl,
        receivedBytes: value.receivedBytes,
        updatedAt: value.updatedAt,
        result: value.result ?? null,
      };
    } catch (error) {
      if (isRecord(error) && error.code === 'ENOENT') return null;
      throw error;
    }
  }

  private async locked<T>(
    keyHash: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = this.locks.get(keyHash) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queued = previous.then(() => current);
    this.locks.set(keyHash, queued);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.locks.get(keyHash) === queued) this.locks.delete(keyHash);
    }
  }

  public async status(
    uploadKey: string,
  ): Promise<ConsoleAttachmentChunkStatus | null> {
    await this.expire();
    const metadata = await this.readMetadata(keyHashOf(uploadKey));
    if (metadata === null) return null;
    return { receivedBytes: metadata.receivedBytes, result: metadata.result };
  }

  public async append(
    uploadKey: string,
    details: Pick<
      ChunkMetadata,
      'totalBytes' | 'fileName' | 'issueOrPullRequestUrl'
    >,
    offset: number,
    content: Uint8Array,
  ): Promise<{
    receivedBytes: number;
    accepted: boolean;
    created: boolean;
    mismatch: boolean;
  }> {
    const keyHash = keyHashOf(uploadKey);
    return this.locked(keyHash, async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      let metadata = await this.readMetadata(keyHash);
      if (metadata !== null) {
        const mismatch =
          metadata.totalBytes !== details.totalBytes ||
          metadata.fileName !== details.fileName ||
          metadata.issueOrPullRequestUrl !== details.issueOrPullRequestUrl;
        if (mismatch || metadata.result !== null)
          return {
            receivedBytes: metadata.receivedBytes,
            accepted: false,
            created: false,
            mismatch,
          };
      } else {
        metadata = {
          ...details,
          uploadKeyHash: keyHash,
          receivedBytes: 0,
          updatedAt: this.now(),
          result: null,
        };
        await writeFile(this.contentPath(keyHash), Buffer.alloc(0), {
          mode: 0o600,
        });
      }
      if (offset !== metadata.receivedBytes)
        return {
          receivedBytes: metadata.receivedBytes,
          accepted: false,
          created: false,
          mismatch: false,
        };
      if (content.byteLength > 0) {
        await appendFile(this.contentPath(keyHash), content);
        metadata.receivedBytes += content.byteLength;
      }
      metadata.updatedAt = this.now();
      await this.writeMetadata(keyHash, metadata);
      return {
        receivedBytes: metadata.receivedBytes,
        accepted: true,
        created: metadata.receivedBytes === content.byteLength,
        mismatch: false,
      };
    });
  }

  public async readContent(uploadKey: string): Promise<Buffer> {
    return readFile(this.contentPath(keyHashOf(uploadKey)));
  }

  public async finish(
    uploadKey: string,
    operation: (
      content: Buffer,
    ) => Promise<{ result: unknown; completed: boolean }>,
  ): Promise<{ receivedBytes: number; result: unknown }> {
    const keyHash = keyHashOf(uploadKey);
    return this.locked(keyHash, async () => {
      const metadata = await this.readMetadata(keyHash);
      if (metadata === null) throw new Error('unknown attachment chunk');
      if (metadata.result !== null)
        return {
          receivedBytes: metadata.receivedBytes,
          result: metadata.result,
        };
      const outcome = await operation(
        await readFile(this.contentPath(keyHash)),
      );
      if (!outcome.completed)
        return {
          receivedBytes: metadata.receivedBytes,
          result: outcome.result,
        };
      metadata.receivedBytes = metadata.totalBytes;
      metadata.result = outcome.result;
      metadata.updatedAt = this.now();
      await this.writeMetadata(keyHash, metadata);
      await rm(this.contentPath(keyHash), { force: true });
      return {
        receivedBytes: metadata.receivedBytes,
        result: metadata.result,
      };
    });
  }

  public async expire(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const cutoff = this.now() - CONSOLE_ATTACHMENT_CHUNK_EXPIRY_MS;
    for (const name of await readdir(this.directory)) {
      if (!name.endsWith('.json')) continue;
      const keyHash = name.slice(0, -5);
      const metadata = await this.readMetadata(keyHash);
      if (metadata !== null && metadata.updatedAt <= cutoff) {
        await rm(this.metadataPath(keyHash), { force: true });
        await rm(this.contentPath(keyHash), { force: true });
      }
    }
  }
}
