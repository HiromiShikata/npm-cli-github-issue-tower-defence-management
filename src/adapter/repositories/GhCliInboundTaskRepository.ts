import type { CandidateTask } from '../../domain/entities/inboundMessage/InboundMessage';
import { INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE } from '../../domain/services/inboundMessage/inboundTriage';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  InboundSearchRateLimitError,
  isSearchRateLimitStderr,
  rateLimitResetEpochSecondsOf,
} from '../../domain/services/inboundMessage/inboundSearchRateLimit';
import { redactInboundReason } from '../../domain/services/inboundMessage/inboundServeLogLine';
import type { InboundTaskRepository } from '../../domain/usecases/adapter-interfaces/InboundTaskRepository';

export const GH_SEARCH_CANDIDATES_MAX_PER_SEARCH =
  INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE;

const issueUrlPattern =
  /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)$/;

const issueRepositoryAndNumberOf = (
  issueUrl: string,
): { repository: string; number: string } => {
  const match = issueUrlPattern.exec(issueUrl);
  if (match === null) {
    throw new Error(
      'issue URL must be https://github.com/{owner}/{repo}/issues/{number}',
    );
  }
  return { repository: match[1], number: match[2] };
};

export const searchTermOf = (text: string): string =>
  text.replace(/["\\\r\n]/g, ' ').trim();

const hasConversationRecordLine = (
  text: string | null,
  conversationId: string,
): boolean =>
  text !== null &&
  text
    .split('\n')
    .some((line) => line.trim() === `Conversation id: ${conversationId}`);

const failureMessageOf = (
  action: string,
  result: { stderr: string; exitCode: number },
): string => {
  const stderr = redactInboundReason(result.stderr.trim());
  return stderr === ''
    ? `${action} failed with exit code ${result.exitCode}`
    : `${action} failed with exit code ${result.exitCode}: ${stderr}`;
};

const summaryOf = (body: string | null): string => {
  if (body === null) return '';
  return body
    .replace(/^\s*From:[^\r\n]*(?:\r?\n|$)/i, '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 200);
};

export class GhCliInboundTaskRepository implements InboundTaskRepository {
  constructor(
    private readonly commandRunner: LocalCommandRunner,
    private readonly assigneeLogin: string,
  ) {
    if (assigneeLogin.trim() === '') {
      throw new Error('assigneeLogin must be a non-blank GitHub login');
    }
  }

  async searchOpenTasksMentioning(
    taskRepository: string,
    searchText: string,
  ): Promise<CandidateTask[]> {
    const items = await this.searchOpenTasksByTerm(
      taskRepository,
      searchText,
      GH_SEARCH_CANDIDATES_MAX_PER_SEARCH,
    );
    return items.map((item) => {
      const task: CandidateTask = {
        issueUrl: item.htmlUrl,
        title: item.title,
      };
      if (item.hasBody) task.summary = summaryOf(item.body);
      return task;
    });
  }

  async searchOpenTasksRecordingConversation(
    taskRepository: string,
    conversationId: string,
  ): Promise<CandidateTask[]> {
    if (conversationId.trim() === '') return [];
    const items = await this.searchOpenTasksByTerm(
      taskRepository,
      conversationId,
      100,
    );
    const matchingItems: SearchItem[] = [];
    for (const item of items) {
      if (hasConversationRecordLine(item.body, conversationId)) {
        matchingItems.push(item);
        continue;
      }
      const { repository, number } = issueRepositoryAndNumberOf(item.htmlUrl);
      const result = await this.commandRunner.runCommand('gh', [
        'api',
        '--paginate',
        `repos/${repository}/issues/${number}/comments`,
        '--jq',
        '.[] | .body | @base64',
      ]);
      if (result.exitCode !== 0) {
        const message = failureMessageOf('gh comments', result);
        if (isSearchRateLimitStderr(result.stderr))
          throw new InboundSearchRateLimitError(
            message,
            rateLimitResetEpochSecondsOf(result.stderr) ??
              (await this.rateLimitResetEpochSeconds('core')),
          );
        throw new Error(message);
      }
      const hasMatchingComment = result.stdout
        .split('\n')
        .filter((line) => line !== '')
        .some((line) =>
          hasConversationRecordLine(
            Buffer.from(line, 'base64').toString('utf8'),
            conversationId,
          ),
        );
      if (hasMatchingComment) matchingItems.push(item);
    }
    return matchingItems.map((item) => {
      const task: CandidateTask = {
        issueUrl: item.htmlUrl,
        title: item.title,
      };
      if (item.hasBody) task.summary = summaryOf(item.body);
      return task;
    });
  }

  private async searchOpenTasksByTerm(
    taskRepository: string,
    searchText: string,
    perPage: number,
  ): Promise<SearchItem[]> {
    const term = searchTermOf(searchText);
    if (term === '') return [];
    const query = `repo:${taskRepository} is:issue is:open "${term}" in:body,comments`;
    const result = await this.commandRunner.runCommand('gh', [
      'api',
      '-X',
      'GET',
      'search/issues',
      '-f',
      `q=${query}`,
      '-f',
      `sort=updated`,
      '-f',
      'order=desc',
      '-f',
      `per_page=${perPage}`,
    ]);
    if (result.exitCode !== 0) {
      const message = failureMessageOf('gh search', result);
      if (isSearchRateLimitStderr(result.stderr)) {
        throw new InboundSearchRateLimitError(
          message,
          rateLimitResetEpochSecondsOf(result.stderr) ??
            (await this.rateLimitResetEpochSeconds('search')),
        );
      }
      throw new Error(message);
    }
    const parsed: unknown = JSON.parse(result.stdout);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('items' in parsed) ||
      !Array.isArray(parsed.items) ||
      !('total_count' in parsed) ||
      typeof parsed.total_count !== 'number'
    ) {
      throw new Error('gh search returned an unexpected shape');
    }
    return parsed.items.map((item: unknown): SearchItem => {
      if (
        typeof item !== 'object' ||
        item === null ||
        !('html_url' in item) ||
        typeof item.html_url !== 'string' ||
        !('title' in item) ||
        typeof item.title !== 'string' ||
        ('body' in item && item.body !== null && typeof item.body !== 'string')
      ) {
        throw new Error('gh search item has an unexpected shape');
      }
      let body: string | null = null;
      if ('body' in item) {
        if (item.body !== null && typeof item.body !== 'string')
          throw new Error('gh search item has an unexpected shape');
        body = item.body;
      }
      return {
        htmlUrl: item.html_url,
        title: item.title,
        hasBody: 'body' in item,
        body,
      };
    });
  }

  private async rateLimitResetEpochSeconds(
    resource: 'search' | 'core',
  ): Promise<number | null> {
    const result = await this.commandRunner.runCommand('gh', [
      'api',
      'rate_limit',
      '--jq',
      `.resources.${resource}.reset`,
    ]);
    if (result.exitCode !== 0) return null;
    const reset = Number(result.stdout.trim());
    return Number.isInteger(reset) && reset > 0 ? reset : null;
  }

  private async rateLimitErrorOf(
    action: string,
    result: { stderr: string; exitCode: number },
    resource: 'search' | 'core',
  ): Promise<InboundSearchRateLimitError> {
    return new InboundSearchRateLimitError(
      failureMessageOf(action, result),
      rateLimitResetEpochSecondsOf(result.stderr) ??
        (await this.rateLimitResetEpochSeconds(resource)),
    );
  }

  async commentOnTask(issueUrl: string, body: string): Promise<void> {
    const { repository, number } = issueRepositoryAndNumberOf(issueUrl);
    const result = await this.commandRunner.runCommand('gh', [
      'api',
      '-X',
      'POST',
      `repos/${repository}/issues/${number}/comments`,
      '-f',
      `body=${body}`,
    ]);
    if (result.exitCode !== 0) {
      if (isSearchRateLimitStderr(result.stderr))
        throw await this.rateLimitErrorOf('gh comment', result, 'core');
      throw new Error(failureMessageOf('gh comment', result));
    }
  }

  async createTask(input: {
    taskRepository: string;
    title: string;
    body: string;
    labelNames: string[];
  }): Promise<CandidateTask> {
    const labelArgs = input.labelNames.flatMap((label) => ['--label', label]);
    const result = await this.commandRunner.runCommand('gh', [
      'issue',
      'create',
      '-R',
      input.taskRepository,
      '--title',
      input.title,
      '--body',
      input.body,
      '--assignee',
      this.assigneeLogin,
      ...labelArgs,
    ]);
    if (result.exitCode !== 0) {
      if (isSearchRateLimitStderr(result.stderr))
        throw await this.rateLimitErrorOf('gh issue create', result, 'core');
      throw new Error(failureMessageOf('gh issue create', result));
    }
    const issueUrl = result.stdout.trim().split('\n').pop() ?? '';
    issueRepositoryAndNumberOf(issueUrl);
    return { issueUrl, title: input.title };
  }
}

type SearchItem = {
  htmlUrl: string;
  title: string;
  hasBody: boolean;
  body: string | null;
};
