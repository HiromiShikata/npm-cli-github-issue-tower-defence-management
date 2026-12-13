import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundStallIssueRepository } from '../../domain/usecases/adapter-interfaces/InboundStallIssueRepository';
export class GhCliInboundStallIssueRepository implements InboundStallIssueRepository {
  constructor(private readonly runner: LocalCommandRunner) {}
  async findOpenStallIssueUrl(repo: string, title: string) {
    const r = await this.runner.runCommand('gh', [
      'api',
      'search/issues',
      '-f',
      `q=repo:${repo} is:issue is:open in:title "${title}"`,
    ]);
    if (r.exitCode !== 0) throw new Error('gh search failed');
    const x = JSON.parse(r.stdout) as { items?: { html_url?: string }[] };
    return x.items?.[0]?.html_url ?? null;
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
    ]);
    if (r.exitCode !== 0) throw new Error('gh issue create failed');
    return r.stdout.trim();
  }
}
