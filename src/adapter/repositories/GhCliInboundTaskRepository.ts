import type { CandidateTask } from '../../domain/entities/inboundMessage/InboundMessage';
import { INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE } from '../../domain/services/inboundMessage/inboundTriage';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  InboundSearchRateLimitError,
  isSearchRateLimitStderr,
  rateLimitResetEpochSecondsOf,
} from '../../domain/services/inboundMessage/inboundSearchRateLimit';
import { redactInboundReason } from '../../domain/services/inboundMessage/inboundServeLogLine';
import {
  mentionsSentMessageId,
  sentMessageOwnersOf,
  type SentMessageMention,
} from '../../domain/services/inboundMessage/inboundSentMessageOwner';
import type { SentMessage } from '../../domain/services/inboundMessage/inboundSentMessageOwner';
import type { InboundTaskRepository } from '../../domain/usecases/adapter-interfaces/InboundTaskRepository';

const SENT_RECORD_SEARCH_BATCH_SIZE = 5;
const SENT_RECORD_SEARCH_MAX_PAGES = 10;

type SearchComment = { body: string; createdAtIso: string };

export const GH_SEARCH_CANDIDATES_MAX_PER_SEARCH =
  INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE;
export const RECENT_OPEN_ISSUE_WINDOW_MS = 10 * 60 * 1000;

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

const ISSUE_BODY_EDIT_COUNT_QUERY =
  'query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){issue(number:$number){userContentEdits(first:1){totalCount}}}}';

const bodyEditTotalCountOfResponse = (stdout: string): number | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || !('data' in parsed))
    return null;
  const data = parsed.data;
  if (typeof data !== 'object' || data === null || !('repository' in data))
    return null;
  const repository = data.repository;
  if (
    typeof repository !== 'object' ||
    repository === null ||
    !('issue' in repository)
  )
    return null;
  const issue = repository.issue;
  if (
    typeof issue !== 'object' ||
    issue === null ||
    !('userContentEdits' in issue)
  )
    return null;
  const edits = issue.userContentEdits;
  if (typeof edits !== 'object' || edits === null || !('totalCount' in edits))
    return null;
  return typeof edits.totalCount === 'number' ? edits.totalCount : null;
};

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
    private readonly clock: () => Date = () => new Date(),
  ) {
    if (assigneeLogin.trim() === '') {
      throw new Error('assigneeLogin must be a non-blank GitHub login');
    }
  }

  async searchOpenTasksMentioning(
    taskRepository: string,
    searchText: string,
  ): Promise<CandidateTask[]> {
    const term = searchTermOf(searchText);
    if (term === '') return [];
    const items = await this.searchOpenTasksByTerm(
      taskRepository,
      searchText,
      GH_SEARCH_CANDIDATES_MAX_PER_SEARCH,
    );
    const recentItems = await this.recentOpenIssueItems(taskRepository);
    const recentMatches = recentItems.filter(
      (item) =>
        item.body !== null &&
        item.body.toLowerCase().includes(term.toLowerCase()),
    );
    return this.mergeCandidateTasks(recentMatches, items).slice(
      0,
      GH_SEARCH_CANDIDATES_MAX_PER_SEARCH,
    );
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
    const recentItems = await this.recentOpenIssueItems(taskRepository);
    return this.mergeCandidateTasks(
      recentItems.filter((item) =>
        hasConversationRecordLine(item.body, conversationId),
      ),
      items.filter((item) =>
        hasConversationRecordLine(item.body, conversationId),
      ),
    );
  }

  async searchOpenTasksMentioningSentMessages(
    taskRepository: string,
    sentMessages: SentMessage[],
  ): Promise<CandidateTask[]> {
    if (sentMessages.length === 0) return [];
    const itemsByUrl = new Map<string, SearchItem>();
    const commentsByUrl = new Map<string, SearchComment[]>();
    const bodyEditTotalCountsByUrl = new Map<string, number>();
    const mentions: SentMessageMention[] = [];
    for (
      let start = 0;
      start < sentMessages.length;
      start += SENT_RECORD_SEARCH_BATCH_SIZE
    ) {
      const batch = sentMessages.slice(
        start,
        start + SENT_RECORD_SEARCH_BATCH_SIZE,
      );
      const items = await this.searchOpenTasksByAnyTerm(
        taskRepository,
        batch.map(({ sentMessageId }) => sentMessageId),
        100,
      );
      for (const item of items) {
        if (item.state !== 'open') continue;
        itemsByUrl.set(item.htmlUrl, item);
        const body = item.body;
        const bodyMentionedBatch =
          body === null
            ? []
            : batch.filter(({ sentMessageId }) =>
                mentionsSentMessageId(body, sentMessageId),
              );
        if (
          bodyMentionedBatch.length > 0 &&
          (await this.bodyEditTotalCountOf(
            item.htmlUrl,
            bodyEditTotalCountsByUrl,
          )) === 0
        )
          for (const { sentMessageId } of bodyMentionedBatch)
            mentions.push({
              sentMessageId,
              issueUrl: item.htmlUrl,
              mentionedAtIso: item.createdAtIso,
            });
        let comments = commentsByUrl.get(item.htmlUrl);
        if (comments === undefined) {
          comments = await this.issueCommentsOf(item.htmlUrl);
          commentsByUrl.set(item.htmlUrl, comments);
        }
        for (const comment of comments) {
          for (const { sentMessageId } of batch) {
            if (mentionsSentMessageId(comment.body, sentMessageId))
              mentions.push({
                sentMessageId,
                issueUrl: item.htmlUrl,
                mentionedAtIso: comment.createdAtIso,
              });
          }
        }
      }
    }
    const owners = new Set(sentMessageOwnersOf(sentMessages, mentions));
    return [...itemsByUrl.values()]
      .filter((item) => owners.has(item.htmlUrl))
      .map((item) => ({ issueUrl: item.htmlUrl, title: item.title }));
  }

  private async bodyEditTotalCountOf(
    htmlUrl: string,
    cache: Map<string, number>,
  ): Promise<number> {
    const cached = cache.get(htmlUrl);
    if (cached !== undefined) return cached;
    const { repository, number } = issueRepositoryAndNumberOf(htmlUrl);
    const [owner, repo] = repository.split('/');
    const result = await this.commandRunner.runCommand('gh', [
      'api',
      'graphql',
      '-f',
      `query=${ISSUE_BODY_EDIT_COUNT_QUERY}`,
      '-F',
      `owner=${owner}`,
      '-F',
      `repo=${repo}`,
      '-F',
      `number=${number}`,
    ]);
    if (result.exitCode !== 0)
      throw new Error(failureMessageOf('gh issue body edit lookup', result));
    const totalCount = bodyEditTotalCountOfResponse(result.stdout);
    if (totalCount === null)
      throw new Error(
        'gh issue body edit lookup returned no userContentEdits totalCount',
      );
    cache.set(htmlUrl, totalCount);
    return totalCount;
  }

  private async issueCommentsOf(htmlUrl: string): Promise<SearchComment[]> {
    const { repository, number } = issueRepositoryAndNumberOf(htmlUrl);
    const result = await this.commandRunner.runCommand('gh', [
      'api',
      '--paginate',
      `repos/${repository}/issues/${number}/comments`,
    ]);
    if (result.exitCode !== 0) {
      const message = failureMessageOf('gh issue comments lookup', result);
      if (isSearchRateLimitStderr(result.stderr))
        throw new InboundSearchRateLimitError(
          message,
          rateLimitResetEpochSecondsOf(result.stderr) ??
            (await this.rateLimitResetEpochSeconds('core')),
        );
      throw new Error(message);
    }
    const values = jsonValuesOf(result.stdout).flatMap((value) =>
      isUnknownArray(value) ? value : [value],
    );
    return values.flatMap((comment): SearchComment[] => {
      if (
        typeof comment !== 'object' ||
        comment === null ||
        !('body' in comment) ||
        typeof comment.body !== 'string' ||
        !('created_at' in comment) ||
        typeof comment.created_at !== 'string'
      )
        return [];
      return [{ body: comment.body, createdAtIso: comment.created_at }];
    });
  }

  async findTaskByExactTitleUpdatedSince(input: {
    taskRepository: string;
    title: string;
    updatedSinceIso: string;
  }): Promise<CandidateTask | null> {
    const result = await this.commandRunner.runCommand('gh', [
      'api',
      '--paginate',
      `repos/${input.taskRepository}/issues?state=all&since=${input.updatedSinceIso}&per_page=100`,
      '--jq',
      '.[]',
    ]);
    if (result.exitCode !== 0) {
      const message = failureMessageOf('gh issue lookup', result);
      if (isSearchRateLimitStderr(result.stderr)) {
        throw new InboundSearchRateLimitError(
          message,
          rateLimitResetEpochSecondsOf(result.stderr) ??
            (await this.rateLimitResetEpochSeconds('core')),
        );
      }
      throw new Error(message);
    }
    const items = jsonValuesOf(result.stdout).flatMap((value) =>
      isUnknownArray(value) ? value : [value],
    );
    for (const item of items) {
      if (
        typeof item !== 'object' ||
        item === null ||
        !('html_url' in item) ||
        typeof item.html_url !== 'string' ||
        !('title' in item) ||
        typeof item.title !== 'string'
      )
        throw new Error('gh issue lookup item has an unexpected shape');
      if ('pull_request' in item) continue;
      if (item.title === input.title)
        return { issueUrl: item.html_url, title: item.title };
    }
    return null;
  }

  private async searchOpenTasksByTerm(
    taskRepository: string,
    searchText: string,
    perPage: number,
    searchInBody = true,
    searchOpenOnly = true,
  ): Promise<SearchItem[]> {
    const term = searchTermOf(searchText);
    if (term === '') return [];
    return this.searchIssueItems(
      `repo:${taskRepository} is:issue${
        searchOpenOnly ? ' is:open' : ''
      } "${term}"${searchInBody ? ' in:body' : ''}`,
      perPage,
    );
  }

  private async searchOpenTasksByAnyTerm(
    taskRepository: string,
    searchTexts: string[],
    perPage: number,
  ): Promise<SearchItem[]> {
    const terms = searchTexts.map(searchTermOf).filter((term) => term !== '');
    if (terms.length === 0) return [];
    const query = `repo:${taskRepository} is:issue is:open (${terms.map((term) => `"${term}"`).join(' OR ')})`;
    const items: SearchItem[] = [];
    for (let page = 1; page <= SENT_RECORD_SEARCH_MAX_PAGES; page += 1) {
      const pageItems = await this.searchIssueItems(query, perPage, page);
      items.push(...pageItems);
      if (pageItems.length < perPage) return items;
    }
    throw new Error(
      `sent-record search has more than ${SENT_RECORD_SEARCH_MAX_PAGES * perPage} results for ${terms.length} sent ids`,
    );
  }

  private async searchIssueItems(
    query: string,
    perPage: number,
    page?: number,
  ): Promise<SearchItem[]> {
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
      ...(page === undefined ? [] : ['-f', `page=${page}`]),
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
        state:
          'state' in item && (item.state === 'open' || item.state === 'closed')
            ? item.state
            : undefined,
        hasBody: 'body' in item,
        body,
        createdAtIso:
          'created_at' in item && typeof item.created_at === 'string'
            ? item.created_at
            : new Date(0).toISOString(),
      };
    });
  }

  private async recentOpenIssueItems(
    taskRepository: string,
  ): Promise<SearchItem[]> {
    const since = new Date(
      this.clock().getTime() - RECENT_OPEN_ISSUE_WINDOW_MS,
    ).toISOString();
    const result = await this.commandRunner.runCommand('gh', [
      'api',
      `repos/${taskRepository}/issues?state=open&since=${since}&per_page=100`,
    ]);
    if (result.exitCode !== 0) {
      const message = failureMessageOf('gh issue list', result);
      if (isSearchRateLimitStderr(result.stderr)) {
        throw new InboundSearchRateLimitError(
          message,
          rateLimitResetEpochSecondsOf(result.stderr) ??
            (await this.rateLimitResetEpochSeconds('core')),
        );
      }
      throw new Error(message);
    }
    const parsed: unknown = JSON.parse(result.stdout);
    if (!Array.isArray(parsed))
      throw new Error('gh issue list returned an unexpected shape');
    return parsed.flatMap((item: unknown): SearchItem[] => {
      if (
        typeof item !== 'object' ||
        item === null ||
        !('html_url' in item) ||
        typeof item.html_url !== 'string' ||
        !('title' in item) ||
        typeof item.title !== 'string' ||
        !('body' in item) ||
        (item.body !== null && typeof item.body !== 'string')
      ) {
        throw new Error('gh issue list item has an unexpected shape');
      }
      if ('pull_request' in item) return [];
      return [
        {
          htmlUrl: item.html_url,
          title: item.title,
          hasBody: 'body' in item,
          body: item.body,
          createdAtIso:
            'created_at' in item && typeof item.created_at === 'string'
              ? item.created_at
              : new Date(0).toISOString(),
        },
      ];
    });
  }

  private mergeCandidateTasks(
    firstItems: SearchItem[],
    secondItems: SearchItem[],
  ): CandidateTask[] {
    const seenIssueUrls = new Set<string>();
    return [...firstItems, ...secondItems].flatMap((item) => {
      if (seenIssueUrls.has(item.htmlUrl)) return [];
      seenIssueUrls.add(item.htmlUrl);
      const task: CandidateTask = {
        issueUrl: item.htmlUrl,
        title: item.title,
      };
      if (item.hasBody) task.summary = summaryOf(item.body);
      return [task];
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

const isUnknownArray = (value: unknown): value is unknown[] =>
  Array.isArray(value);

const jsonValuesOf = (text: string): unknown[] => {
  const values: unknown[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{' || char === '[') {
      if (depth === 0) start = index;
      depth += 1;
    } else if (char === '}' || char === ']') {
      depth -= 1;
      if (depth === 0) values.push(JSON.parse(text.slice(start, index + 1)));
    }
  }
  return values;
};

type SearchItem = {
  htmlUrl: string;
  title: string;
  state?: 'open' | 'closed';
  hasBody: boolean;
  body: string | null;
  createdAtIso: string;
};
