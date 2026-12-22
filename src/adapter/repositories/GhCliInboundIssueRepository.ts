import type { InboundIssueRepository } from '../../domain/usecases/adapter-interfaces/InboundIssueRepository';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';

type GhCliIssueViewOutput = {
  title: string;
  state: string;
};

const isGhCliIssueViewOutput = (
  value: unknown,
): value is GhCliIssueViewOutput =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  'title' in value &&
  typeof value.title === 'string' &&
  'state' in value &&
  typeof value.state === 'string';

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
    if (!isGhCliIssueViewOutput(parsed))
      throw new Error('gh issue view output is invalid');
    return parsed.state === 'OPEN' ? parsed.title : null;
  }
}
