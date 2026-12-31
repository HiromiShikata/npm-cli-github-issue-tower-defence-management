import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from 'node:fs';
import { dirname } from 'node:path';
import type {
  RateLimitQueuedWrite,
  RateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';

export const createFilePressedOperationOutcomeStore = (params: {
  filePath: string;
  now: () => Date;
  legacyFilePath?: string;
}): RateLimitWriteQueue => {
  const items = new Map<string, RateLimitQueuedWrite>();
  let needsSeparator = false;
  let truncatedBytes = 0;
  let completeBytes = 0;
  let lastCompaction = params.now().getTime();
  const unexpired = (item: RateLimitQueuedWrite): boolean =>
    params.now().getTime() - Date.parse(item.completedAt ?? item.enqueuedAt) <
    30 * 24 * 60 * 60 * 1000;
  const write = (path: string, contents: string, flags: string): void => {
    const fd = openSync(path, flags, 0o600);
    try {
      let offset = 0;
      const buffer = Buffer.from(contents);
      while (offset < buffer.length) offset += writeSync(fd, buffer, offset);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  const rewrite = (): void => {
    mkdirSync(dirname(params.filePath), { recursive: true });
    const temporary = `${params.filePath}.${process.pid}.${randomUUID()}.tmp`;
    write(
      temporary,
      [...items.values()].map((item) => `${JSON.stringify(item)}\n`).join(''),
      'wx',
    );
    renameSync(temporary, params.filePath);
    needsSeparator = false;
    truncatedBytes = 0;
  };
  const apply = (value: unknown): void => {
    if (
      typeof value !== 'object' ||
      value === null ||
      !('id' in value) ||
      typeof value.id !== 'string'
    )
      throw new Error('Invalid outcome record');
    if ('deleted' in value && value.deleted === true) {
      items.delete(value.id);
      return;
    }
    if (
      !('args' in value) ||
      !Array.isArray(value.args) ||
      !('enqueuedAt' in value) ||
      typeof value.enqueuedAt !== 'string' ||
      !('method' in value) ||
      typeof value.method !== 'string' ||
      !('tokenKey' in value) ||
      typeof value.tokenKey !== 'string' ||
      !('rateLimitResetAt' in value) ||
      (value.rateLimitResetAt !== null &&
        typeof value.rateLimitResetAt !== 'string') ||
      !('resendAttempts' in value) ||
      typeof value.resendAttempts !== 'number' ||
      ('completedAt' in value && typeof value.completedAt !== 'string')
    )
      throw new Error('Invalid outcome record');
    const item: RateLimitQueuedWrite = {
      ...value,
      id: value.id,
      method: value.method,
      tokenKey: value.tokenKey,
      args: value.args,
      enqueuedAt: value.enqueuedAt,
      rateLimitResetAt: value.rateLimitResetAt,
      resendAttempts: value.resendAttempts,
      ...('completedAt' in value && typeof value.completedAt === 'string'
        ? { completedAt: value.completedAt }
        : {}),
    };
    items.delete(item.id);
    if (unexpired(item)) items.set(item.id, item);
  };
  const exists = existsSync(params.filePath);
  if (exists) {
    const content = readFileSync(params.filePath, 'utf8');
    needsSeparator = content.length > 0 && !content.endsWith('\n');
    const lines = content.split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (!line) continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch (error) {
        if (needsSeparator && index === lines.length - 1) {
          truncatedBytes = Buffer.byteLength(line);
          completeBytes = Buffer.byteLength(content) - truncatedBytes;
          break;
        }
        throw error;
      }
      apply(value);
    }
  } else if (params.legacyFilePath && existsSync(params.legacyFilePath)) {
    const legacy: unknown = JSON.parse(
      readFileSync(params.legacyFilePath, 'utf8'),
    );
    if (!Array.isArray(legacy))
      throw new Error('Invalid legacy outcome records');
    for (const item of legacy) apply(item);
    rewrite();
  }
  const appendLine = (value: object): void => {
    mkdirSync(dirname(params.filePath), { recursive: true });
    if (truncatedBytes > 0) {
      const fd = openSync(params.filePath, 'r+');
      try {
        ftruncateSync(fd, completeBytes);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      truncatedBytes = 0;
    }
    if (params.now().getTime() - lastCompaction >= 60 * 60 * 1000) {
      for (const [id, item] of items) {
        if (!unexpired(item)) items.delete(id);
      }
      rewrite();
      lastCompaction = params.now().getTime();
    }
    write(
      params.filePath,
      `${needsSeparator ? '\n' : ''}${JSON.stringify(value)}\n`,
      'a',
    );
    needsSeparator = false;
  };
  const remove = (id: string): void => {
    if (!items.has(id)) return;
    appendLine({ id, deleted: true });
    items.delete(id);
  };
  return {
    list: () => [...items.values()].filter(unexpired),
    append: (item) => {
      appendLine(item);
      items.delete(item.id);
      items.set(item.id, item);
    },
    update: (item) => {
      if (!items.has(item.id)) return;
      appendLine(item);
      items.delete(item.id);
      items.set(item.id, item);
    },
    remove,
    deadLetter: (id) => {
      const item = items.get(id);
      if (!item) return;
      mkdirSync(dirname(params.filePath), { recursive: true });
      write(
        `${params.filePath}.dead-letter.jsonl`,
        `${JSON.stringify(item)}\n`,
        'a',
      );
      remove(id);
    },
  };
};
