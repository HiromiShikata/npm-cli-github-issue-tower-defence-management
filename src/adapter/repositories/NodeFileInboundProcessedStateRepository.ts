import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import type { InboundProcessedStateRepository } from '../../domain/usecases/adapter-interfaces/InboundProcessedStateRepository';

type StateFile = { processedMessageKeys: string[] };

const isStateFile = (value: unknown): value is StateFile =>
  typeof value === 'object' &&
  value !== null &&
  'processedMessageKeys' in value &&
  Array.isArray(value.processedMessageKeys) &&
  value.processedMessageKeys.every((key) => typeof key === 'string');

export class NodeFileInboundProcessedStateRepository implements InboundProcessedStateRepository {
  private static readonly writeQueues = new Map<string, Promise<void>>();
  private processedKeys: Set<string> | null = null;

  constructor(private readonly stateFilePath: string) {}

  async isProcessed(messageKey: string): Promise<boolean> {
    return (await this.readKeys()).has(messageKey);
  }

  async markProcessed(messageKeys: string[]): Promise<void> {
    const previousWrite =
      NodeFileInboundProcessedStateRepository.writeQueues.get(
        this.stateFilePath,
      ) ?? Promise.resolve();
    const currentWrite = previousWrite.then(async () => {
      const keys = await this.readKeys();
      for (const key of messageKeys) keys.add(key);
      const temporaryPath = `${this.stateFilePath}.${process.pid}.${randomUUID()}.tmp`;
      const content: StateFile = { processedMessageKeys: [...keys] };
      await fs.promises.mkdir(path.dirname(this.stateFilePath), {
        recursive: true,
      });
      await fs.promises.writeFile(temporaryPath, JSON.stringify(content));
      await fs.promises.rename(temporaryPath, this.stateFilePath);
      this.processedKeys = keys;
    });
    NodeFileInboundProcessedStateRepository.writeQueues.set(
      this.stateFilePath,
      currentWrite.catch(() => undefined),
    );
    await currentWrite;
  }

  private async readKeys(): Promise<Set<string>> {
    let keys: Set<string>;
    try {
      const parsed: unknown = JSON.parse(
        await fs.promises.readFile(this.stateFilePath, 'utf8'),
      );
      if (!isStateFile(parsed)) {
        throw new Error(
          `inbound state file has an unexpected shape: ${this.stateFilePath}`,
        );
      }
      keys = new Set(parsed.processedMessageKeys);
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        keys = new Set();
      } else {
        throw error;
      }
    }
    this.processedKeys = keys;
    return keys;
  }
}
