import { mkdir, readFile, writeFile } from 'fs/promises';
import { dirname } from 'path';

import type { GithubRepositoryIdStore as GithubRepositoryIdStorePort } from './GithubUserAssetUploader';

export class GithubRepositoryIdStore implements GithubRepositoryIdStorePort {
  constructor(private readonly filePath: string) {}

  async load(repositoryKey: string): Promise<number | null> {
    try {
      const value: unknown = JSON.parse(await readFile(this.filePath, 'utf8'));
      const values =
        typeof value === 'object' && value !== null
          ? (value as Record<string, unknown>)
          : null;
      if (
        values === null ||
        !(repositoryKey in values) ||
        typeof values[repositoryKey] !== 'number'
      ) {
        return null;
      }
      return values[repositoryKey];
    } catch {
      return null;
    }
  }

  async save(repositoryKey: string, repositoryId: number): Promise<void> {
    let values: Record<string, number> = {};
    try {
      const parsed: unknown = JSON.parse(await readFile(this.filePath, 'utf8'));
      if (typeof parsed === 'object' && parsed !== null) {
        values = Object.fromEntries(
          Object.entries(parsed).filter(
            (entry): entry is [string, number] => typeof entry[1] === 'number',
          ),
        );
      }
    } catch {
      values = {};
    }
    values[repositoryKey] = repositoryId;
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, JSON.stringify(values), 'utf8');
  }
}
