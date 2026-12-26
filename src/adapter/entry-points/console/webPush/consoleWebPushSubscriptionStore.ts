import * as fs from 'node:fs';
import * as path from 'node:path';

export type ConsoleWebPushSubscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

export type ConsoleWebPushSubscriptionRecord = ConsoleWebPushSubscription & {
  lastSentRevision: number;
  lastSentAt: number | null;
};

export type ConsoleWebPushSubscriptionStore = {
  list: () => Promise<ConsoleWebPushSubscriptionRecord[]>;
  save: (record: ConsoleWebPushSubscriptionRecord) => Promise<void>;
  delete: (endpoint: string) => Promise<void>;
};

export class FileSystemConsoleWebPushSubscriptionStore implements ConsoleWebPushSubscriptionStore {
  constructor(private readonly filePath: string) {}

  async list(): Promise<ConsoleWebPushSubscriptionRecord[]> {
    try {
      const parsed: unknown = JSON.parse(
        await fs.promises.readFile(this.filePath, 'utf8'),
      );
      return Array.isArray(parsed) && parsed.every(isSubscriptionRecord)
        ? parsed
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
    const records = await this.list();
    const index = records.findIndex(
      (entry) => entry.endpoint === record.endpoint,
    );
    if (index >= 0) records[index] = record;
    else records.push(record);
    await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${process.pid}.tmp`;
    await fs.promises.writeFile(temporaryPath, JSON.stringify(records));
    await fs.promises.rename(temporaryPath, this.filePath);
  }

  async delete(endpoint: string): Promise<void> {
    const records = (await this.list()).filter(
      (entry) => entry.endpoint !== endpoint,
    );
    await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${process.pid}.tmp`;
    await fs.promises.writeFile(temporaryPath, JSON.stringify(records));
    await fs.promises.rename(temporaryPath, this.filePath);
  }
}

const isSubscriptionRecord = (
  value: unknown,
): value is ConsoleWebPushSubscriptionRecord =>
  typeof value === 'object' &&
  value !== null &&
  'endpoint' in value &&
  'keys' in value &&
  'lastSentRevision' in value &&
  'lastSentAt' in value;
