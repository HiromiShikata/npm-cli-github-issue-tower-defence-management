import { withInboundStateFileLock } from './inboundStateFileLock';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';

const isIssueUrlsState = (value: unknown): value is { issueUrls: string[] } =>
  typeof value === 'object' &&
  value !== null &&
  'issueUrls' in value &&
  Array.isArray(value.issueUrls) &&
  value.issueUrls.every((issueUrl) => typeof issueUrl === 'string');

export class NodeFileOwnerReplyTaskCreatedRepository {
  constructor(private readonly filePath: string) {}

  async readIssueUrls(): Promise<string[]> {
    const value = await readJsonFileOrNull(this.filePath);
    if (value === null) return [];
    if (!isIssueUrlsState(value))
      throw new Error(
        `owner reply task state has an unexpected shape: ${this.filePath}`,
      );
    return value.issueUrls;
  }

  async appendIssueUrls(issueUrls: string[]): Promise<void> {
    if (issueUrls.length === 0) return;
    await withInboundStateFileLock(this.filePath, async () => {
      const existing = await this.readIssueUrls();
      await writeJsonFileAtomically(this.filePath, {
        issueUrls: [...new Set([...existing, ...issueUrls])],
      });
    });
  }
}
