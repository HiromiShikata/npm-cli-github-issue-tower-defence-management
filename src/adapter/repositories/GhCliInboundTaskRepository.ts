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
import type {
  InboundIssueWorkflowState,
  InboundTaskRepository,
  InboundTaskSearchOptions,
} from '../../domain/usecases/adapter-interfaces/InboundTaskRepository';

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

const hasConversationSpaceRecordLine = (
  text: string | null,
  conversationKey: string,
): boolean => {
  const prefix = `Conversation id: ${conversationKey}`;
  return (
    text !== null &&
    text.split('\n').some((line) => {
      const trimmedLine = line.trim();
      return trimmedLine === prefix || trimmedLine.startsWith(`${prefix}/`);
    })
  );
};

const ISSUE_BODY_EDITS_QUERY =
  'query($owner:String!,$repo:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$repo){issue(number:$number){userContentEdits(first:100,after:$cursor){totalCount pageInfo{hasNextPage endCursor} nodes{createdAt diff}}}}}';
const ISSUE_BODY_EDITS_MAX_PAGES = 10;

const TDPM_TRACKING_QUERY = `query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){issue(number:$number){projectItems(first:10){nodes{agent:fieldValueByName(name:"Agent"){... on ProjectV2ItemFieldSingleSelectValue{name}} status:fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}}}}`;

const isObjectValue = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const valueAt = (value: unknown, key: string): unknown =>
  isObjectValue(value) ? value[key] : undefined;

const fieldNameOf = (value: unknown): string | null => {
  const name = valueAt(value, 'name');
  return typeof name === 'string' ? name : null;
};

const trackingNodesOf = (
  stdout: string,
): { agent: string | null; status: string | null }[] => {
  const parsed: unknown = JSON.parse(stdout);
  const nodes = valueAt(
    valueAt(
      valueAt(valueAt(valueAt(parsed, 'data'), 'repository'), 'issue'),
      'projectItems',
    ),
    'nodes',
  );
  if (!Array.isArray(nodes))
    throw new Error('GitHub TDPM tracking response has an unexpected shape');
  return nodes.map((node: unknown) => ({
    agent: fieldNameOf(valueAt(node, 'agent')),
    status: fieldNameOf(valueAt(node, 'status')),
  }));
};

const ISSUE_WORKFLOW_QUERY = `query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){issue(number:$number){projectItems(first:100){nodes{id project{id fields(first:100){nodes{... on ProjectV2SingleSelectField{id name options{id name}} ... on ProjectV2Field{id name}}}} field{name} value{... on ProjectV2ItemFieldSingleSelectValue{name optionId} ... on ProjectV2ItemFieldDateValue{date} ... on ProjectV2ItemFieldNumberValue{number}}}}}}}}`;
const UPDATE_PROJECT_FIELD_MUTATION = `mutation($projectId:ID!,$itemId:ID!,$fieldId:ID!,$value:ProjectV2FieldValue!){updateProjectV2ItemFieldValue(input:{projectId:$projectId,itemId:$itemId,fieldId:$fieldId,value:$value}){projectV2Item{id}}}`;
const CLEAR_PROJECT_FIELD_MUTATION = `mutation($projectId:ID!,$itemId:ID!,$fieldId:ID!){clearProjectV2ItemFieldValue(input:{projectId:$projectId,itemId:$itemId,fieldId:$fieldId}){projectV2Item{id}}}`;

type WorkflowItem = {
  id: string;
  project: {
    id: string;
    fields: {
      nodes: Array<{
        id: string;
        name: string;
        options?: Array<{ id: string; name: string }>;
      }>;
    };
  };
  field: { name: string };
  value: {
    name?: string;
    optionId?: string;
    date?: string;
    number?: number;
  } | null;
};

const isWorkflowItem = (value: unknown): value is WorkflowItem =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  typeof value.id === 'string' &&
  'project' in value &&
  typeof value.project === 'object' &&
  value.project !== null &&
  'id' in value.project &&
  typeof value.project.id === 'string' &&
  'field' in value &&
  typeof value.field === 'object' &&
  value.field !== null &&
  'name' in value.field &&
  typeof value.field.name === 'string';

const workflowItemsOf = (stdout: string): WorkflowItem[] => {
  const parsed: unknown = JSON.parse(stdout);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('data' in parsed) ||
    typeof parsed.data !== 'object' ||
    parsed.data === null ||
    !('repository' in parsed.data) ||
    typeof parsed.data.repository !== 'object' ||
    parsed.data.repository === null ||
    !('issue' in parsed.data.repository) ||
    typeof parsed.data.repository.issue !== 'object' ||
    parsed.data.repository.issue === null ||
    !('projectItems' in parsed.data.repository.issue) ||
    typeof parsed.data.repository.issue.projectItems !== 'object' ||
    parsed.data.repository.issue.projectItems === null ||
    !('nodes' in parsed.data.repository.issue.projectItems) ||
    !Array.isArray(parsed.data.repository.issue.projectItems.nodes)
  )
    throw new Error('GitHub workflow state response has an unexpected shape');
  return parsed.data.repository.issue.projectItems.nodes.flatMap((node) =>
    isWorkflowItem(node) ? [node] : [],
  );
};

type IssueBodyEdit = { createdAtIso: string; diff: string };
type IssueBodyEditsPage = {
  totalCount: number;
  hasNextPage: boolean;
  endCursor: string | null;
  nodes: IssueBodyEdit[];
};

const issueBodyEditOfNode = (node: unknown): IssueBodyEdit | null => {
  if (typeof node !== 'object' || node === null) return null;
  if (!('createdAt' in node) || typeof node.createdAt !== 'string') return null;
  if (!('diff' in node) || typeof node.diff !== 'string') return null;
  return { createdAtIso: node.createdAt, diff: node.diff };
};

const issueBodyEditsPageOfResponse = (
  stdout: string,
): IssueBodyEditsPage | null => {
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
  if (
    typeof edits !== 'object' ||
    edits === null ||
    !('totalCount' in edits) ||
    typeof edits.totalCount !== 'number'
  )
    return null;
  if (edits.totalCount === 0)
    return { totalCount: 0, hasNextPage: false, endCursor: null, nodes: [] };
  if (
    !('pageInfo' in edits) ||
    typeof edits.pageInfo !== 'object' ||
    edits.pageInfo === null ||
    !('hasNextPage' in edits.pageInfo) ||
    typeof edits.pageInfo.hasNextPage !== 'boolean' ||
    !('endCursor' in edits.pageInfo) ||
    (typeof edits.pageInfo.endCursor !== 'string' &&
      edits.pageInfo.endCursor !== null) ||
    !('nodes' in edits) ||
    !Array.isArray(edits.nodes)
  )
    return null;
  const nodes: IssueBodyEdit[] = [];
  for (const node of edits.nodes) {
    const edit = issueBodyEditOfNode(node);
    if (edit === null) return null;
    nodes.push(edit);
  }
  return {
    totalCount: edits.totalCount,
    hasNextPage: edits.pageInfo.hasNextPage,
    endCursor: edits.pageInfo.endCursor,
    nodes,
  };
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
  private lastTaskRepository: string | null = null;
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
    options?: InboundTaskSearchOptions,
  ): Promise<CandidateTask[]> {
    this.lastTaskRepository = taskRepository;
    const term = searchTermOf(searchText);
    if (term === '') return [];
    const items = await this.searchOpenTasksByTerm(
      taskRepository,
      searchText,
      GH_SEARCH_CANDIDATES_MAX_PER_SEARCH,
      true,
      true,
      options?.includeTitle === true,
    );
    const recentItems = await this.recentOpenIssueItems(taskRepository);
    const recentMatches = recentItems.filter(
      (item) =>
        (item.body !== null &&
          item.body.toLowerCase().includes(term.toLowerCase())) ||
        (options?.includeTitle === true &&
          item.title.toLowerCase().includes(term.toLowerCase())),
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

  async taskRecordsConversation(
    candidate: CandidateTask,
    conversationKey: string,
  ): Promise<boolean> {
    if (conversationKey.trim() === '') return false;
    if (hasConversationSpaceRecordLine(candidate.body ?? null, conversationKey))
      return true;
    const comments = await this.issueCommentsOf(candidate.issueUrl);
    return comments.some((comment) =>
      hasConversationSpaceRecordLine(comment.body, conversationKey),
    );
  }

  async searchOpenTasksMentioningSentMessages(
    taskRepository: string,
    sentMessages: SentMessage[],
  ): Promise<CandidateTask[]> {
    if (sentMessages.length === 0) return [];
    const itemsByUrl = new Map<string, SearchItem>();
    const commentsByUrl = new Map<string, SearchComment[]>();
    const creationTimeBodiesByUrl = new Map<string, string>();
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
        if (body !== null) {
          const creationTimeBody = await this.creationTimeBodyOf(
            item.htmlUrl,
            body,
            creationTimeBodiesByUrl,
          );
          for (const { sentMessageId } of batch)
            if (mentionsSentMessageId(creationTimeBody, sentMessageId))
              mentions.push({
                sentMessageId,
                issueUrl: item.htmlUrl,
                mentionedAtIso: item.createdAtIso,
              });
        }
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
      .map((item) => {
        const task: CandidateTask = {
          issueUrl: item.htmlUrl,
          title: item.title,
        };
        if (item.body !== null) task.body = item.body;
        return task;
      });
  }

  private async creationTimeBodyOf(
    htmlUrl: string,
    currentBody: string,
    cache: Map<string, string>,
  ): Promise<string> {
    const cached = cache.get(htmlUrl);
    if (cached !== undefined) return cached;
    const { repository, number } = issueRepositoryAndNumberOf(htmlUrl);
    const [owner, repo] = repository.split('/');
    let oldest: IssueBodyEdit | null = null;
    let firstPageTotalCount: number | null = null;
    let cursor: string | null = null;
    for (let page = 1; ; page += 1) {
      if (page > ISSUE_BODY_EDITS_MAX_PAGES)
        throw new Error(
          `gh issue body edit history of ${htmlUrl} runs beyond ${ISSUE_BODY_EDITS_MAX_PAGES} pages of 100`,
        );
      const result = await this.commandRunner.runCommand('gh', [
        'api',
        'graphql',
        '-f',
        `query=${ISSUE_BODY_EDITS_QUERY}`,
        '-F',
        `owner=${owner}`,
        '-F',
        `repo=${repo}`,
        '-F',
        `number=${number}`,
        '-F',
        `cursor=${cursor ?? 'null'}`,
      ]);
      if (result.exitCode !== 0)
        throw new Error(failureMessageOf('gh issue body edit lookup', result));
      const editsPage = issueBodyEditsPageOfResponse(result.stdout);
      if (editsPage === null)
        throw new Error(
          'gh issue body edit lookup returned no userContentEdits page',
        );
      firstPageTotalCount ??= editsPage.totalCount;
      for (const edit of editsPage.nodes)
        if (oldest === null || edit.createdAtIso < oldest.createdAtIso)
          oldest = edit;
      if (!editsPage.hasNextPage || editsPage.endCursor === null) break;
      cursor = editsPage.endCursor;
    }
    if (oldest === null && firstPageTotalCount !== 0)
      throw new Error(
        `gh issue body edit lookup of ${htmlUrl} returned no edit nodes for a non-zero totalCount`,
      );
    const creationTimeBody = oldest === null ? currentBody : oldest.diff;
    cache.set(htmlUrl, creationTimeBody);
    return creationTimeBody;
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
    searchInTitle = false,
  ): Promise<SearchItem[]> {
    const term = searchTermOf(searchText);
    if (term === '') return [];
    return this.searchIssueItems(
      `repo:${taskRepository} is:issue${
        searchOpenOnly ? ' is:open' : ''
      } "${term}"${searchInTitle ? ' in:title,body' : searchInBody ? ' in:body' : ''}`,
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
      if (item.hasBody && item.body !== null) task.body = item.body;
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

  private async isTdpmTracked(issueUrl: string): Promise<boolean> {
    const { repository, number } = issueRepositoryAndNumberOf(issueUrl);
    const [owner, repo] = repository.split('/');
    const result = await this.commandRunner.runCommand('gh', [
      'api',
      'graphql',
      '-f',
      `query=${TDPM_TRACKING_QUERY}`,
      '-F',
      `owner=${owner}`,
      '-F',
      `repo=${repo}`,
      '-F',
      `number=${number}`,
    ]);
    if (result.exitCode !== 0)
      throw new Error(failureMessageOf('gh TDPM tracking lookup', result));
    return trackingNodesOf(result.stdout).some(
      (node) => node.agent !== null && node.status !== 'Icebox',
    );
  }

  async readIssueWorkflowState(
    issueUrl: string,
  ): Promise<InboundIssueWorkflowState> {
    const { repository, number } = issueRepositoryAndNumberOf(issueUrl);
    const [owner, repo] = repository.split('/');
    const result = await this.commandRunner.runCommand('gh', [
      'api',
      'graphql',
      '-f',
      `query=${ISSUE_WORKFLOW_QUERY}`,
      '-F',
      `owner=${owner}`,
      '-F',
      `repo=${repo}`,
      '-F',
      `number=${number}`,
    ]);
    if (result.exitCode !== 0)
      throw new Error(failureMessageOf('gh workflow state lookup', result));
    const item = workflowItemsOf(result.stdout)[0];
    if (item === undefined)
      throw new Error(`issue is not in a project: ${issueUrl}`);
    const fields = workflowItemsOf(result.stdout).filter(
      (candidate) => candidate.project.id === item.project.id,
    );
    const valueOf = (name: string) =>
      fields.find((candidate) => candidate.field.name === name)?.value ?? null;
    const status = valueOf('Status');
    const nextActionDate = valueOf('Next Action Date');
    const nextActionHour = valueOf('Next Action Hour');
    return {
      status: status?.name ?? null,
      nextActionDate:
        nextActionDate?.date === undefined
          ? null
          : new Date(`${nextActionDate.date}T00:00:00Z`),
      nextActionHour:
        nextActionHour?.number ??
        (nextActionHour?.name === undefined
          ? null
          : Number(nextActionHour.name)),
    };
  }

  async updateIssueWorkflowState(
    issueUrl: string,
    change: { status: string | null; clearNextAction: boolean },
  ): Promise<void> {
    const { repository, number } = issueRepositoryAndNumberOf(issueUrl);
    const [owner, repo] = repository.split('/');
    const lookup = await this.commandRunner.runCommand('gh', [
      'api',
      'graphql',
      '-f',
      `query=${ISSUE_WORKFLOW_QUERY}`,
      '-F',
      `owner=${owner}`,
      '-F',
      `repo=${repo}`,
      '-F',
      `number=${number}`,
    ]);
    if (lookup.exitCode !== 0)
      throw new Error(failureMessageOf('gh workflow state lookup', lookup));
    const items = workflowItemsOf(lookup.stdout);
    const item = items[0];
    if (item === undefined)
      throw new Error(`issue is not in a project: ${issueUrl}`);
    const updateStatus = async (
      fieldId: string,
      optionId: string,
    ): Promise<void> => {
      const result = await this.commandRunner.runCommand('gh', [
        'api',
        'graphql',
        '-f',
        `query=${UPDATE_PROJECT_FIELD_MUTATION.replace('$value:ProjectV2FieldValue!', '').replace('value:$value', `value:{singleSelectOptionId:"${optionId}"}`)}`,
        '-F',
        `projectId=${item.project.id}`,
        '-F',
        `itemId=${item.id}`,
        '-F',
        `fieldId=${fieldId}`,
      ]);
      if (result.exitCode !== 0)
        throw new Error(failureMessageOf('gh workflow state update', result));
    };
    const clear = async (fieldId: string): Promise<void> => {
      const result = await this.commandRunner.runCommand('gh', [
        'api',
        'graphql',
        '-f',
        `query=${CLEAR_PROJECT_FIELD_MUTATION}`,
        '-F',
        `projectId=${item.project.id}`,
        '-F',
        `itemId=${item.id}`,
        '-F',
        `fieldId=${fieldId}`,
      ]);
      if (result.exitCode !== 0)
        throw new Error(failureMessageOf('gh workflow state update', result));
    };
    if (change.status !== null) {
      const field = item.project.fields.nodes.find(
        (candidate) => candidate.name === 'Status',
      );
      const option = field?.options?.find(
        (candidate) => candidate.name === change.status,
      );
      if (field === undefined || option === undefined)
        throw new Error(`project has no ${change.status} status option`);
      await updateStatus(field.id, option.id);
    }
    if (change.clearNextAction) {
      for (const fieldName of ['Next Action Date', 'Next Action Hour']) {
        const field = item.project.fields.nodes.find(
          (candidate) => candidate.name === fieldName,
        );
        if (field !== undefined) await clear(field.id);
      }
    }
  }

  async findOpenTaskCandidatesByKeywords(
    keywordsOrRepository: readonly string[] | string,
    repositoryKeywords?: readonly string[],
  ): Promise<CandidateTask[]> {
    const taskRepository =
      typeof keywordsOrRepository === 'string'
        ? keywordsOrRepository
        : this.lastTaskRepository;
    const keywords =
      typeof keywordsOrRepository === 'string'
        ? repositoryKeywords === undefined
          ? []
          : repositoryKeywords
        : keywordsOrRepository;
    if (taskRepository === null || keywords.length === 0) return [];
    const tasks = new Map<string, CandidateTask>();
    for (const keyword of keywords) {
      const items = await this.searchIssueItems(
        `repo:${taskRepository} is:issue state:open "${searchTermOf(keyword)}"`,
        GH_SEARCH_CANDIDATES_MAX_PER_SEARCH,
      );
      for (const item of items)
        if (!tasks.has(item.htmlUrl))
          tasks.set(item.htmlUrl, {
            issueUrl: item.htmlUrl,
            title: item.title,
          });
    }
    const trackedTasks: CandidateTask[] = [];
    for (const task of tasks.values())
      if (await this.isTdpmTracked(task.issueUrl)) trackedTasks.push(task);
    return trackedTasks;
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
