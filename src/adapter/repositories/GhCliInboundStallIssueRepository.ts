import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundStallIssueRepository } from '../../domain/usecases/adapter-interfaces/InboundStallIssueRepository';
export class GhCliInboundStallIssueRepository implements InboundStallIssueRepository {
  constructor(
    private readonly runner: LocalCommandRunner,
    private readonly assigneeLogin: string,
  ) {
    if (assigneeLogin.trim() === '') {
      throw new Error('assigneeLogin must be a non-blank GitHub login');
    }
  }
  async findOpenStallIssueUrl(repo: string, title: string) {
    const r = await this.runner.runCommand('gh', [
      'api',
      '--method',
      'GET',
      'search/issues',
      '-f',
      `q=repo:${repo} is:issue is:open in:title "${title}"`,
    ]);
    if (r.exitCode !== 0) throw new Error('gh search failed');
    const x: unknown = JSON.parse(r.stdout);
    if (!record(x) || !Array.isArray(x.items)) return null;
    const first: unknown = x.items[0];
    return record(first) && typeof first.html_url === 'string'
      ? first.html_url
      : null;
  }
  async createStallIssue(i: {
    taskRepository: string;
    title: string;
    body: string;
  }) {
    const r = await this.runner.runCommand('gh', [
      'issue',
      'create',
      '-R',
      i.taskRepository,
      '--title',
      i.title,
      '--body',
      i.body,
      '--assignee',
      this.assigneeLogin,
    ]);
    if (r.exitCode !== 0) throw new Error('gh issue create failed');
    return r.stdout.trim();
  }
}
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
