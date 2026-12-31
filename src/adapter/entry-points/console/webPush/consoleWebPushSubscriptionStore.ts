import * as fs from 'node:fs';
import * as path from 'node:path';

export type ConsoleWebPushSubscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

export type ConsoleWebPushSubscriptionRecord = ConsoleWebPushSubscription & {
  lastSentOwnerActedFingerprint: string | null;
  lastSentOtherFingerprint: string | null;
  lastSentAt: number | null;
};

export type ConsoleWebPushSubscriptionStore = {
  list: () => Promise<ConsoleWebPushSubscriptionRecord[]>;
  save: (record: ConsoleWebPushSubscriptionRecord) => Promise<void>;
  delete: (endpoint: string) => Promise<void>;
};

export class FileSystemConsoleWebPushSubscriptionStore implements ConsoleWebPushSubscriptionStore {
  private operation: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async list(): Promise<ConsoleWebPushSubscriptionRecord[]> {
    try {
      const parsed: unknown = JSON.parse(
        await fs.promises.readFile(this.filePath, 'utf8'),
      );
      return Array.isArray(parsed)
        ? parsed.flatMap((entry) => {
            const record = toSubscriptionRecord(entry);
            return record === null ? [] : [record];
          })
        : [];
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT'
      )
        return [];
      throw error;
    }
  }

  async save(record: ConsoleWebPushSubscriptionRecord): Promise<void> {
    await this.enqueue(async () => {
      const records = await this.list();
      const index = records.findIndex(
        (entry) => entry.endpoint === record.endpoint,
      );
      if (index >= 0) records[index] = record;
      else records.push(record);
      await this.write(records);
    });
  }

  async delete(endpoint: string): Promise<void> {
    await this.enqueue(async () => {
      const records = (await this.list()).filter(
        (entry) => entry.endpoint !== endpoint,
      );
      await this.write(records);
    });
  }

  private async enqueue(operation: () => Promise<void>): Promise<void> {
    const previous = this.operation;
    const current = previous.then(operation, operation);
    this.operation = current.catch(() => undefined);
    await current;
  }

  private async write(
    records: ConsoleWebPushSubscriptionRecord[],
  ): Promise<void> {
    await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${process.pid}.tmp`;
    await fs.promises.writeFile(temporaryPath, JSON.stringify(records));
    await fs.promises.rename(temporaryPath, this.filePath);
  }
}

const storesByOptions = new WeakMap<object, ConsoleWebPushSubscriptionStore>();

export const getConsoleWebPushSubscriptionStore = (input: {
  optionsKey: object;
  dataDirectory: string;
  actionStoreDirectory: string | null | undefined;
}): ConsoleWebPushSubscriptionStore => {
  const existing = storesByOptions.get(input.optionsKey);
  if (existing !== undefined) return existing;
  const store = new FileSystemConsoleWebPushSubscriptionStore(
    path.join(
      input.actionStoreDirectory ?? input.dataDirectory,
      'console-web-push',
      'subscriptions.json',
    ),
  );
  storesByOptions.set(input.optionsKey, store);
  return store;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const stringOrNull = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

const toSubscriptionRecord = (
  value: unknown,
): ConsoleWebPushSubscriptionRecord | null => {
  if (
    !isRecord(value) ||
    typeof value.endpoint !== 'string' ||
    !isRecord(value.keys) ||
    typeof value.keys.p256dh !== 'string' ||
    typeof value.keys.auth !== 'string' ||
    (typeof value.lastSentAt !== 'number' && value.lastSentAt !== null)
  )
    return null;
  return {
    endpoint: value.endpoint,
    keys: { p256dh: value.keys.p256dh, auth: value.keys.auth },
    lastSentOwnerActedFingerprint: stringOrNull(
      value.lastSentOwnerActedFingerprint,
    ),
    lastSentOtherFingerprint: stringOrNull(value.lastSentOtherFingerprint),
    lastSentAt: value.lastSentAt,
  };
};
