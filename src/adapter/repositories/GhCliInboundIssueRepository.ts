import type { InboundIssueRepository } from '../../domain/usecases/adapter-interfaces/InboundIssueRepository';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';

export class GhCliInboundIssueRepository implements InboundIssueRepository {
  private readonly titles = new Map<string, Promise<string | null>>();
  constructor(private readonly commandRunner: LocalCommandRunner) {}
  readOpenIssueTitle(issueUrl: string): Promise<string | null> {
    const existing = this.titles.get(issueUrl);
    if (existing !== undefined) return existing;
    const promise = this.read(issueUrl);
    this.titles.set(issueUrl, promise);
    return promise;
  }
  private async read(issueUrl: string): Promise<string | null> {
    const result = await this.commandRunner.runCommand('gh', [
      'issue',
      'view',
      issueUrl,
      '--json',
      'title,state',
    ]);
    if (result.exitCode !== 0)
      throw new Error(`gh issue view exited with code ${result.exitCode}`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      throw new Error('gh issue view output must be JSON');
    }
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      typeof (parsed as Record<string, unknown>).title !== 'string' ||
      typeof (parsed as Record<string, unknown>).state !== 'string'
    )
      throw new Error('gh issue view output is invalid');
    return (parsed as { title: string; state: string }).state === 'OPEN'
      ? (parsed as { title: string }).title
      : null;
  }
}
