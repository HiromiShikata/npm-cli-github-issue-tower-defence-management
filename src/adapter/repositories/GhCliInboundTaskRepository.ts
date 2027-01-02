import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type {
  CandidateTask,
  InboundMessage,
  RecentInboundTaskSearchResult,
} from '../../domain/entities/inboundMessage/InboundMessage';
import { INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE } from '../../domain/services/inboundMessage/inboundTriage';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  InboundSearchRateLimitError,
  isSearchRateLimitStderr,
  rateLimitResetEpochSecondsOf,
} from '../../domain/services/inboundMessage/inboundSearchRateLimit';
import { redactInboundReason } from '../../domain/services/inboundMessage/inboundServeLogLine';
import {
  isSentMessageRecordedByRecipientAndTime,
  mentionsSentMessageId,
  recipientRecordOwnerOf,
  sentMessageOwnersOf,
  type SentMessageMention,
} from '../../domain/services/inboundMessage/inboundSentMessageOwner';
import type {
  RecipientRecordCandidate,
  SentMessage,
} from '../../domain/services/inboundMessage/inboundSentMessageOwner';
import {
  inboundNewTaskTitleOf,
  inboundTaskBodyPartsOf,
  inboundTaskCommentHeaderOf,
  isInboundNewTaskBodyOf,
  isInboundTaskCommentBody,
} from '../../domain/services/inboundMessage/inboundTaskComment';
import type {
  InboundTaskRepository,
  InboundTaskSearchOptions,
  InboundTaskSearchScope,
} from '../../domain/usecases/adapter-interfaces/InboundTaskRepository';
import { GitHubSearchPacer } from './GitHubSearchPacer';
import {
  GITHUB_LOOKUP_MAX_CONCURRENT_REQUESTS,
  runWithConcurrencyLimit,
  valueOfSettledLookup,
  type SettledLookup,
} from './boundedLookups';
import { searchRateLimitWaitMillisecondsOf } from '../../domain/services/inboundMessage/inboundSearchRateLimit';
import {
  type ProjectBoardOwnerField,
  projectBoardOf,
  projectSearchQualifierOf,
} from '../../domain/services/projectSearchQualifierOf';
import {
  counterpartyKeysInRecordText,
  PUBLIC_WEBMAIL_DOMAINS,
  SERVICE_DOMAINS,
  organizationLabelOfDomain,
  recipientAddressesInSendRecordText,
  type CounterpartyKey,
  type CounterpartyRecordTask,
  type RecordedCounterpartyKey,
} from '../../domain/services/inboundMessage/inboundCounterpartyKey';
import type { InboundTaskText } from '../../domain/entities/inboundMessage/InboundTaskText';
import type { InboundCounterpartyKeyRules } from '../../domain/entities/inboundMessage/InboundCounterpartyKeyRules';

const SENT_RECORD_SEARCH_BATCH_SIZE = 5;
const ISSUE_LOOKUP_BATCH_SIZE = 20;
const GITHUB_SEARCH_MAX_PAGES = 10;
const MAX_CONCURRENT_COMMENT_LOOKUPS = 4;
const SEARCH_QUERY_MAX_TERMS = 6;
const SEARCH_QUERY_MAX_LENGTH = 256;

const isOrganizationLabelSearchable = (
  domain: string,
  ownDomains: readonly string[],
  rules: InboundCounterpartyKeyRules,
): boolean =>
  ![
    ...PUBLIC_WEBMAIL_DOMAINS,
    ...SERVICE_DOMAINS,
    ...rules.serviceDomains,
    ...rules.portalRelayDomains,
    ...ownDomains,
  ].some((excludedDomain) => excludedDomain.toLowerCase() === domain);

const searchTermChunksOf = (
  prefix: string,
  terms: readonly string[],
): string[][] => {
  const chunks: string[][] = [];
  let current: string[] = [];
  for (const term of terms) {
    const candidate = [...current, term];
    const candidateLength =
      prefix.length +
      candidate.map((item) => `"${item}"`).join(' OR ').length +
      ')'.length;
    if (
      current.length > 0 &&
      (candidate.length > SEARCH_QUERY_MAX_TERMS ||
        candidateLength > SEARCH_QUERY_MAX_LENGTH)
    ) {
      chunks.push(current);
      current = [term];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
};

type TimedRecordText = { createdAtIso: string; text: string };

const recipientRecordCompletedAtOf = (
  pieces: readonly TimedRecordText[],
  sentMessage: SentMessage,
): string | null => {
  if (
    !isSentMessageRecordedByRecipientAndTime(
      pieces.map(({ text }) => text).join('\n'),
      sentMessage,
    )
  )
    return null;
  const inCreationOrder = [...pieces].sort(
    (a, b) => Date.parse(a.createdAtIso) - Date.parse(b.createdAtIso),
  );
  let accumulated = '';
  for (const piece of inCreationOrder) {
    accumulated =
      accumulated === '' ? piece.text : `${accumulated}\n${piece.text}`;
    if (isSentMessageRecordedByRecipientAndTime(accumulated, sentMessage))
      return piece.createdAtIso;
  }
  return null;
};

const escapeRegExp = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type SearchComment = { body: string; createdAtIso: string };

const URL_PATTERN =
  /https?:\/\/[^\s<>"'()[\]{}\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uff00-\uffef]+/gi;

const UTC_ISO_TIMESTAMP_PATTERN = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?Z/;

const sendTimeIsoOf = (
  text: string,
  commentCreatedAtIso: string,
): string | null => {
  if (/^Sent at \(UTC\): /m.test(text)) return null;
  const commentCreatedAt = Date.parse(commentCreatedAtIso);
  const timestamps = [
    ...text.matchAll(new RegExp(UTC_ISO_TIMESTAMP_PATTERN, 'g')),
  ]
    .map((match) => match[0])
    .filter((timestamp) => Date.parse(timestamp) <= commentCreatedAt);
  if (timestamps.length === 0) {
    if (text.match(UTC_ISO_TIMESTAMP_PATTERN) === null) return null;
    return commentCreatedAtIso;
  }
  return timestamps.reduce((latestTimestamp, timestamp) =>
    Date.parse(timestamp) > Date.parse(latestTimestamp)
      ? timestamp
      : latestTimestamp,
  );
};

const sendRecordCounterpartyKeysOf = (
  text: string,
  ownDomains: readonly string[],
  rules: InboundCounterpartyKeyRules,
): CounterpartyKey[] => {
  const formSiteDomains = [
    ...text.matchAll(/Channel:\s*https?:\/\/(?:www\.)?([^/\s]+)/gi),
    ...text
      .split('\n')
      .flatMap((line) =>
        /(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?Z|\d{2}:\d{2}:\d{2}Z)/.test(
          line,
        ) && line.includes('フォーム')
          ? [...line.matchAll(/https?:\/\/(?:www\.)?([^/\s]+)/gi)]
          : [],
      ),
  ].map((match) => `ドメイン: ${match[1]}`);
  return counterpartyKeysInRecordText(
    [text.replace(URL_PATTERN, ' '), ...formSiteDomains].join('\n'),
    ownDomains,
    rules,
  );
};

const inboundReplySentAtIsoOf = (comment: SearchComment): string =>
  comment.body.match(/^Sent at \(UTC\): (\S+)$/m)?.[1] ?? comment.createdAtIso;

const isMentionedAtOrAfterSentMessage = (
  sentMessage: SentMessage,
  mentionedAtIso: string,
): boolean => {
  const sentAt = Date.parse(sentMessage.sentAtIso);
  const mentionedAt = Date.parse(mentionedAtIso);
  return mentionedAt >= sentAt;
};

export const GH_SEARCH_CANDIDATES_MAX_PER_SEARCH =
  INBOUND_TRIAGE_CANDIDATES_MAX_PER_MESSAGE;
export const RECENT_OPEN_ISSUE_WINDOW_MS = 10 * 60 * 1000;
export const BOARD_RECENT_ITEMS_MAX_PAGES = 30;
export const BOARD_OPEN_ITEMS_MAX_PAGES = 100;

const boardRecentItemsQueryOf = (
  ownerField: ProjectBoardOwnerField,
): string => `query InboundBoardRecentItems($owner: String!, $number: Int!, $searchQuery: String!, $after: String) {
  ${ownerField}(login: $owner) {
    projectV2(number: $number) {
      items(first: 100, after: $after, query: $searchQuery) {
        pageInfo { hasNextPage endCursor }
        nodes { content { __typename ... on Issue { url title body state createdAt updatedAt } } }
      }
    }
  }
}`;

const boardOpenItemsQueryOf = (
  ownerField: ProjectBoardOwnerField,
): string => `query InboundBoardOpenItems($owner: String!, $number: Int!, $after: String) {
  ${ownerField}(login: $owner) {
    projectV2(number: $number) {
      items(first: 100, after: $after, query: "is:issue is:open") {
        pageInfo { hasNextPage endCursor }
        nodes { content { __typename ... on Issue { url title body state updatedAt comments(last: 100) { totalCount nodes { body } } } } }
      }
    }
  }
}`;

type BoardIssue = {
  url: string;
  title: string;
  body: string | null;
  state: string;
  createdAt: string;
  updatedAt: string;
};

type BoardItemsPage = {
  hasNextPage: boolean;
  endCursor: string | null;
  issues: BoardIssue[];
};

type BoardOpenItemsPage = {
  hasNextPage: boolean;
  endCursor: string | null;
  issues: Array<
    BoardIssue & {
      comments: { totalCount: number; bodies: string[] };
    }
  >;
};

const unexpectedBoardResponseError = (label: string): Error =>
  new Error(`project board response has an unexpected shape at ${label}`);

const recordOf = (value: unknown, label: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw unexpectedBoardResponseError(label);
  const record: Record<string, unknown> = { ...value };
  return record;
};

const stringOf = (value: unknown, label: string): string => {
  if (typeof value !== 'string') throw unexpectedBoardResponseError(label);
  return value;
};

const boardItemsPageOf = (
  stdout: string,
  ownerField: ProjectBoardOwnerField,
): BoardItemsPage => {
  const data = recordOf(recordOf(JSON.parse(stdout), 'root').data, 'data');
  const owner = recordOf(data[ownerField], ownerField);
  const project = recordOf(owner.projectV2, 'projectV2');
  const items = recordOf(project.items, 'items');
  const pageInfo = recordOf(items.pageInfo, 'pageInfo');
  if (typeof pageInfo.hasNextPage !== 'boolean')
    throw unexpectedBoardResponseError('pageInfo.hasNextPage');
  if (!Array.isArray(items.nodes))
    throw unexpectedBoardResponseError('items.nodes');
  const issues = items.nodes.flatMap((node: unknown): BoardIssue[] => {
    const content = recordOf(node, 'items.nodes[]').content;
    if (typeof content !== 'object' || content === null) return [];
    const issue = recordOf(content, 'content');
    if (issue.__typename !== 'Issue') return [];
    return [
      {
        url: stringOf(issue.url, 'content.url'),
        title: stringOf(issue.title, 'content.title'),
        body: issue.body === null ? null : stringOf(issue.body, 'content.body'),
        state: stringOf(issue.state, 'content.state'),
        createdAt: stringOf(issue.createdAt, 'content.createdAt'),
        updatedAt: stringOf(issue.updatedAt, 'content.updatedAt'),
      },
    ];
  });
  return {
    hasNextPage: pageInfo.hasNextPage,
    endCursor:
      typeof pageInfo.endCursor === 'string' ? pageInfo.endCursor : null,
    issues,
  };
};

const boardOpenItemsPageOf = (
  stdout: string,
  ownerField: ProjectBoardOwnerField,
): BoardOpenItemsPage => {
  const data = recordOf(recordOf(JSON.parse(stdout), 'root').data, 'data');
  const owner = recordOf(data[ownerField], ownerField);
  const project = recordOf(owner.projectV2, 'projectV2');
  const items = recordOf(project.items, 'items');
  const pageInfo = recordOf(items.pageInfo, 'items.pageInfo');
  if (typeof pageInfo.hasNextPage !== 'boolean')
    throw unexpectedBoardResponseError('items.pageInfo.hasNextPage');
  if (!Array.isArray(items.nodes))
    throw unexpectedBoardResponseError('items.nodes');
  const issues = items.nodes.flatMap((node: unknown) => {
    const content = recordOf(node, 'items.nodes[]').content;
    if (typeof content !== 'object' || content === null) return [];
    const issue = recordOf(content, 'content');
    if (issue.__typename !== 'Issue') return [];
    const comments = recordOf(issue.comments, 'content.comments');
    if (
      typeof comments.totalCount !== 'number' ||
      !Array.isArray(comments.nodes)
    )
      throw unexpectedBoardResponseError('content.comments');
    const bodies = comments.nodes.map((comment: unknown) =>
      stringOf(
        recordOf(comment, 'content.comments.nodes[]').body,
        'comment.body',
      ),
    );
    return [
      {
        url: stringOf(issue.url, 'content.url'),
        title: stringOf(issue.title, 'content.title'),
        body: issue.body === null ? null : stringOf(issue.body, 'content.body'),
        state: stringOf(issue.state, 'content.state'),
        createdAt: '',
        updatedAt: stringOf(issue.updatedAt, 'content.updatedAt'),
        comments: { totalCount: comments.totalCount, bodies },
      },
    ];
  });
  return {
    hasNextPage: pageInfo.hasNextPage,
    endCursor:
      typeof pageInfo.endCursor === 'string' ? pageInfo.endCursor : null,
    issues,
  };
};

const issueUrlPattern =
  /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)$/;

const temporaryBodyFileOf = (body: string): string => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'tdpm-inbound-body-'),
  );
  const filePath = path.join(directory, 'body');
  fs.writeFileSync(filePath, body, 'utf8');
  return filePath;
};

const removeTemporaryBodyFile = (filePath: string): void => {
  fs.rmSync(path.dirname(filePath), { recursive: true, force: true });
};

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

export const mentionExcerptsOf = (
  text: string,
  conversationId: string,
): string[] => {
  const excerpts: string[] = [];
  let searchStart = 0;
  while (excerpts.length < 5) {
    const occurrenceIndex = text.indexOf(conversationId, searchStart);
    if (occurrenceIndex === -1) break;
    const start = Math.max(0, occurrenceIndex - 200);
    const end = Math.min(
      text.length,
      occurrenceIndex + conversationId.length + 200,
    );
    const excerpt = text.slice(start, end);
    if (!excerpts.includes(excerpt)) excerpts.push(excerpt);
    searchStart = occurrenceIndex + conversationId.length;
  }
  return excerpts;
};

const hasSenderRecordLine = (
  text: string | null,
  senderAddress: string,
): boolean =>
  text !== null &&
  text.split('\n').some((line) => line.trim() === `Sender: ${senderAddress}`);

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

const hasSentTableRecordForMessageId = (
  text: string,
  sentMessageId: string,
): boolean =>
  new RegExp(
    `^\\s*\\|\\s*送信\\s*\\|\\s*\\x60?${escapeRegExp(sentMessageId)}\\x60?\\s*\\|?\\s*$`,
    'm',
  ).test(text);

const hasThreadIdSentence = (text: string, conversationKey: string): boolean =>
  new RegExp(
    `(?:^|[\\s。！？])スレッドの ID は ${escapeRegExp(conversationKey)}(?=$|[\\s。！？])`,
  ).test(text);

const hasInlineSentMailThreadRecord = (
  text: string,
  conversationKey: string,
): boolean => {
  const threadToken = new RegExp(
    `Gmail\\s+スレッド\\s+ID=\\x60?${escapeRegExp(conversationKey)}\\x60?(?=$|[\\s、,])`,
  );
  return text
    .split('\n')
    .some((line) => /(?:^|[\s、,])To=/.test(line) && threadToken.test(line));
};

const hasConversationCommentRecord = (
  text: string,
  conversationKey: string,
): boolean => {
  const isAgentWrittenComment = /^\s*From: :robot:/.test(text);
  if (isAgentWrittenComment) {
    const threadLabels =
      '(?:Gmail\\s+スレッド\\s+ID|スレッド(?:\\s+ID)?|Thread(?:\\s+ID)?|会話\\s+ID)';
    const sentLabels = '(?:送信(?:日時)?|Sent)';
    const escapedConversationKey = escapeRegExp(conversationKey);
    const hasThreadTableRecord = new RegExp(
      `^\\s*\\|\\s*${threadLabels}\\s*\\|\\s*\\x60?${escapedConversationKey}\\x60?\\s*\\|?\\s*$`,
      'im',
    );
    const hasThreadLineRecord = new RegExp(
      `^\\s*[-*]?\\s*${threadLabels}\\s*[:：]\\s*\\x60?${escapedConversationKey}\\x60?\\s*$`,
      'im',
    );
    const hasSentTableRecord = new RegExp(
      `^\\s*\\|\\s*${sentLabels}\\s*\\|`,
      'im',
    );
    const hasSentLineRecord = new RegExp(
      `^\\s*[-*]?\\s*${sentLabels}\\s*[:：]`,
      'im',
    );
    const reportLinesOutsideFencedCodeBlocks: string[] = [];
    let isInsideFencedCodeBlock = false;
    for (const line of text.split('\n')) {
      if (/^\s*```/.test(line)) {
        isInsideFencedCodeBlock = !isInsideFencedCodeBlock;
        continue;
      }
      if (!isInsideFencedCodeBlock)
        reportLinesOutsideFencedCodeBlocks.push(line);
    }
    const reportTextOutsideFencedCodeBlocks =
      reportLinesOutsideFencedCodeBlocks.join('\n');
    const unquotedReportText = reportTextOutsideFencedCodeBlocks.replace(
      /`[^`]*`/g,
      '',
    );
    const hasRelayedInboundMessageHeader = text
      .split('\n')
      .some((line) => /^\s*(?:Sender:|Sent at \(UTC\):)/.test(line));
    return (
      ((hasThreadTableRecord.test(text) || hasThreadLineRecord.test(text)) &&
        (hasSentTableRecord.test(text) || hasSentLineRecord.test(text))) ||
      (!hasRelayedInboundMessageHeader &&
        (hasConversationSpaceRecordLine(unquotedReportText, conversationKey) ||
          hasInlineSentMailThreadRecord(unquotedReportText, conversationKey)))
    );
  }
  if (/^\s*Sender:/.test(text)) {
    return false;
  }
  const unquotedText = text.replace(/`[^`]*`/g, '');
  return (
    hasConversationSpaceRecordLine(unquotedText, conversationKey) ||
    hasThreadIdSentence(unquotedText, conversationKey)
  );
};

const ISSUE_BODY_EDITS_QUERY =
  'query($owner:String!,$repo:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$repo){issue(number:$number){userContentEdits(first:100,after:$cursor){totalCount pageInfo{hasNextPage endCursor} nodes{createdAt diff}}}}}';
const ISSUE_BODY_EDITS_MAX_PAGES = 10;

type IssueBodyEdit = { createdAtIso: string; diff: string | null };
type IssueBodyEditsFetch = {
  edits: IssueBodyEdit[];
  firstPageTotalCount: number;
  oldest: IssueBodyEdit | null;
};
type CandidateItemLookup = {
  comments: SearchComment[];
  bodyEdits: IssueBodyEditsFetch | undefined;
};
type BatchedIssueLookup = {
  issueUrl: string;
  title: string | undefined;
  body: string | null | undefined;
  comments: SearchComment[] | undefined;
  bodyEdits: IssueBodyEditsFetch | undefined;
};
type BatchedIssuePageLookup = {
  issueUrl: string;
  title: string | undefined;
  body: string | null | undefined;
  commentsPage:
    | {
        comments: SearchComment[];
        hasNextPage: boolean;
        endCursor: string | null;
      }
    | undefined;
  bodyEditsPage:
    | {
        fetch: IssueBodyEditsFetch;
        needsFallback: boolean;
      }
    | undefined;
};
type IssueBodyEditsPage = {
  totalCount: number;
  hasNextPage: boolean;
  endCursor: string | null;
  rawNodeCount: number;
  nodes: IssueBodyEdit[];
};

const commentsRequiredOf = (
  commentsByUrl: ReadonlyMap<string, SearchComment[]>,
  issueUrl: string,
): SearchComment[] => {
  const comments = commentsByUrl.get(issueUrl);
  if (comments === undefined)
    throw new Error(`comments lookup is missing for ${issueUrl}`);
  return comments;
};

const issueBodyEditNodeOf = (node: unknown): IssueBodyEdit | null => {
  if (typeof node !== 'object' || node === null) return null;
  if (!('createdAt' in node) || typeof node.createdAt !== 'string') return null;
  if (
    !('diff' in node) ||
    (typeof node.diff !== 'string' && node.diff !== null)
  )
    return null;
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
  if (edits === null)
    return {
      totalCount: 0,
      hasNextPage: false,
      endCursor: null,
      rawNodeCount: 0,
      nodes: [],
    };
  if (
    typeof edits !== 'object' ||
    !('totalCount' in edits) ||
    typeof edits.totalCount !== 'number'
  )
    return null;
  if (edits.totalCount === 0)
    return {
      totalCount: 0,
      hasNextPage: false,
      endCursor: null,
      rawNodeCount: 0,
      nodes: [],
    };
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
    const edit = issueBodyEditNodeOf(node);
    if (edit === null) return null;
    nodes.push(edit);
  }
  return {
    totalCount: edits.totalCount,
    hasNextPage: edits.pageInfo.hasNextPage,
    endCursor: edits.pageInfo.endCursor,
    rawNodeCount: edits.nodes.length,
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

const goalSectionOf = (body: string): string | null => {
  const lines = body.split('\n');
  const start = lines.findIndex((line) => /^## ゴール[ \t]*\r?$/.test(line));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,2}\s/.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
};

const summaryOf = (body: string | null): string => {
  if (body === null) return '';
  const goal = goalSectionOf(body);
  const source = goal !== null && goal.trim() !== '' ? goal : body;
  return source
    .replace(/^\s*From:[^\r\n]*(?:\r?\n|$)/i, '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 200);
};

const itemMentionsTerm = (
  item: SearchItem,
  term: string,
  searchInTitle: boolean,
  matchAsCounterpartyName = false,
): boolean => {
  const matches = (text: string): boolean => {
    if (!matchAsCounterpartyName)
      return text.toLowerCase().includes(term.toLowerCase());
    if (/^[a-z0-9]+$/i.test(term))
      return new RegExp(
        `(?<![a-z0-9])${escapeRegExp(term)}(?![a-z0-9])`,
        'i',
      ).test(text);
    if (/(?:株式会社|合同会社|有限会社)/.test(term)) return text.includes(term);
    return new RegExp(
      `${escapeRegExp(term)}[\\u0020\\u3000]*(?:さん|様|氏)`,
    ).test(text);
  };
  return (
    (item.body !== null && matches(item.body)) ||
    (searchInTitle && matches(item.title))
  );
};

export class GhCliInboundTaskRepository implements InboundTaskRepository {
  private readonly recentOpenIssueItemsCache = new Map<
    string,
    Promise<SearchItem[]>
  >();
  private readonly issueBodyEditsCache = new Map<
    string,
    Promise<IssueBodyEditsFetch>
  >();
  constructor(
    private readonly commandRunner: LocalCommandRunner,
    private readonly assigneeLogin: string,
    private readonly clock: () => Date = () => new Date(),
    private readonly searchPacer: GitHubSearchPacer = new GitHubSearchPacer(),
  ) {
    if (assigneeLogin.trim() === '') {
      throw new Error('assigneeLogin must be a non-blank GitHub login');
    }
  }

  beginSearchCycle(): void {
    this.recentOpenIssueItemsCache.clear();
  }

  endSearchCycle(): void {}

  async findTaskTextByIssueUrl(
    issueUrl: string,
    options?: { rethrowOnError?: boolean },
  ): Promise<InboundTaskText | null> {
    try {
      const { repository, number } = issueRepositoryAndNumberOf(issueUrl);
      const issueResult = await this.commandRunner.runCommand('gh', [
        'api',
        `repos/${repository}/issues/${number}`,
      ]);
      if (issueResult.exitCode !== 0)
        throw new Error(failureMessageOf('gh issue lookup', issueResult));
      const issue: unknown = JSON.parse(issueResult.stdout);
      if (
        typeof issue !== 'object' ||
        issue === null ||
        !('title' in issue) ||
        !('body' in issue) ||
        typeof issue.title !== 'string' ||
        (typeof issue.body !== 'string' && issue.body !== null)
      )
        throw new Error('gh issue lookup returned an unexpected shape');
      const comments = await this.issueCommentsOf(issueUrl);
      return {
        issueUrl,
        title: issue.title,
        body: issue.body ?? '',
        inboundWrittenComments: comments
          .filter((comment) => isInboundTaskCommentBody(comment.body))
          .map((comment) => comment.body),
        otherComments: comments
          .filter((comment) => !isInboundTaskCommentBody(comment.body))
          .map((comment) => comment.body),
      };
    } catch (error) {
      console.error(
        `GhCliInboundTaskRepository: could not read task text ${issueUrl}`,
        error,
      );
      if (options?.rethrowOnError === true) throw error;
      return null;
    }
  }

  async findTaskTextsByIssueUrls(
    issueUrls: string[],
  ): Promise<(InboundTaskText | null)[]> {
    const lookups = await this.lookUpIssueData(
      issueUrls.map((htmlUrl) => ({ htmlUrl })),
      new Map(),
      new Map(),
      false,
      true,
      true,
    );
    return issueUrls.map((issueUrl) => {
      const lookup = lookups.get(issueUrl);
      if (
        lookup?.title === undefined ||
        lookup.body === undefined ||
        lookup.comments === undefined
      )
        return null;
      return {
        issueUrl,
        title: lookup.title,
        body: lookup.body ?? '',
        inboundWrittenComments: lookup.comments
          .filter((comment) => isInboundTaskCommentBody(comment.body))
          .map((comment) => comment.body),
        otherComments: lookup.comments
          .filter((comment) => !isInboundTaskCommentBody(comment.body))
          .map((comment) => comment.body),
      };
    });
  }

  async searchOpenTasksMentioning(
    searchScope: InboundTaskSearchScope,
    searchText: string,
    options?: InboundTaskSearchOptions,
  ): Promise<CandidateTask[]> {
    const term = searchTermOf(searchText);
    if (term === '') return [];
    const candidateLimit =
      options?.limit ?? GH_SEARCH_CANDIDATES_MAX_PER_SEARCH;
    const items = await this.searchOpenTasksByTerm(
      searchScope,
      searchText,
      candidateLimit,
      true,
      true,
      options?.includeTitle === true,
      options?.includeComments === true,
    );
    const filteredItems =
      options?.includeComments === true
        ? await this.filterItemsMentioningTerm(
            items,
            term,
            options?.includeTitle === true,
            options?.includeInboundWrittenComments === true,
            options?.matchAsCounterpartyName === true,
          )
        : items;
    const recentItems = await this.recentOpenIssueItems(searchScope);
    const recentMatches = recentItems.filter((item) =>
      itemMentionsTerm(
        item,
        term,
        options?.includeTitle === true,
        options?.matchAsCounterpartyName === true,
      ),
    );
    const tasks = this.mergeCandidateTasks(recentMatches, filteredItems).slice(
      0,
      candidateLimit,
    );
    if (options?.includeCommentBodies !== true) return tasks;
    const commentsByUrl = await this.lookUpComments(
      tasks.map((task) => ({ htmlUrl: task.issueUrl })),
    );
    return tasks.map((task) => ({
      ...task,
      commentBodies: commentsRequiredOf(commentsByUrl, task.issueUrl)
        .map((comment) => comment.body)
        .filter((body) => !isInboundTaskCommentBody(body)),
    }));
  }

  async listOpenBoardTasks(
    searchScope: InboundTaskSearchScope,
  ): Promise<CandidateTask[]> {
    const board = projectBoardOf(searchScope.projectUrl);
    const tasks: CandidateTask[] = [];
    let after: string | null = null;
    for (let page = 0; page < BOARD_OPEN_ITEMS_MAX_PAGES; page += 1) {
      const result = await this.commandRunner.runCommand('gh', [
        'api',
        'graphql',
        '-f',
        `query=${boardOpenItemsQueryOf(board.ownerField)}`,
        '-f',
        `owner=${board.owner}`,
        '-F',
        `number=${board.number}`,
        ...(after === null ? [] : ['-f', `after=${after}`]),
      ]);
      if (result.exitCode !== 0) {
        const message = failureMessageOf('gh api graphql', result);
        if (isSearchRateLimitStderr(result.stderr))
          throw new InboundSearchRateLimitError(
            message,
            rateLimitResetEpochSecondsOf(result.stderr) ??
              (await this.rateLimitResetEpochSeconds('core')),
          );
        throw new Error(message);
      }
      const pageResult = boardOpenItemsPageOf(result.stdout, board.ownerField);
      for (const issue of pageResult.issues) {
        const commentBodies =
          issue.comments.totalCount > issue.comments.bodies.length
            ? (await this.issueCommentsOf(issue.url)).map(
                (comment) => comment.body,
              )
            : issue.comments.bodies;
        const task: CandidateTask = {
          issueUrl: issue.url,
          title: issue.title,
          ...(issue.body === null ? {} : { body: issue.body }),
          commentBodies: commentBodies.filter(
            (body) => !isInboundTaskCommentBody(body),
          ),
        };
        tasks.push(task);
      }
      if (!pageResult.hasNextPage) return tasks;
      after = pageResult.endCursor;
    }
    throw new Error(
      `project board open-item listing has more than ${BOARD_OPEN_ITEMS_MAX_PAGES} pages of items`,
    );
  }

  async searchOpenTasksMentioningAny(
    searchScope: InboundTaskSearchScope,
    searchTexts: string[],
    options?: InboundTaskSearchOptions,
  ): Promise<CandidateTask[]> {
    const terms = searchTexts.map(searchTermOf).filter((term) => term !== '');
    if (terms.length === 0) return [];
    const searchFields = [
      ...(options?.includeTitle === true ? ['title', 'body'] : ['body']),
      ...(options?.includeComments === true ? ['comments'] : []),
    ];
    const query = `${projectSearchQualifierOf(searchScope.projectUrl)} is:issue is:open (${terms
      .map((term) => `"${term}"`)
      .join(' OR ')}) in:${searchFields.join(',')}`;
    const items = await this.searchIssueItems(
      query,
      GH_SEARCH_CANDIDATES_MAX_PER_SEARCH,
    );
    const searchInTitle = options?.includeTitle === true;
    const filteredItems =
      options?.includeComments === true
        ? await this.filterItemsMentioningAnyTerm(
            items,
            terms,
            searchInTitle,
            options?.includeInboundWrittenComments === true,
          )
        : items;
    const recentItems = await this.recentOpenIssueItems(searchScope);
    const recentMatches = recentItems.filter((item) =>
      terms.some((term) => itemMentionsTerm(item, term, searchInTitle)),
    );
    return this.mergeCandidateTasks(recentMatches, filteredItems).slice(
      0,
      GH_SEARCH_CANDIDATES_MAX_PER_SEARCH,
    );
  }

  async searchOpenTasksRecordingConversation(
    searchScope: InboundTaskSearchScope,
    conversationId: string,
  ): Promise<CandidateTask[]> {
    if (conversationId.trim() === '') return [];
    let items = await this.searchOpenTasksByTerm(
      searchScope,
      conversationId,
      100,
    );
    const recentItems = await this.recentOpenIssueItems(searchScope);
    let candidates = this.mergeCandidateTasks(recentItems, items);
    if (candidates.length === 0) {
      items = await this.searchOpenTasksByTerm(
        searchScope,
        conversationId,
        100,
        true,
        true,
        false,
        true,
      );
      candidates = this.mergeCandidateTasks(recentItems, items);
    }
    const matchingCandidates: CandidateTask[] = [];
    const commentsByUrl = await this.lookUpComments(
      candidates
        .filter(
          (candidate) =>
            !hasConversationRecordLine(
              candidate.body ?? null,
              conversationId,
            ) &&
            !hasConversationSpaceRecordLine(
              candidate.body ?? null,
              conversationId,
            ),
        )
        .map((candidate) => ({ htmlUrl: candidate.issueUrl })),
    );
    for (const candidate of candidates) {
      const hasBodyRecord =
        hasConversationRecordLine(candidate.body ?? null, conversationId) ||
        hasConversationSpaceRecordLine(candidate.body ?? null, conversationId);
      if (hasBodyRecord) matchingCandidates.push(candidate);
      else {
        const hasCommentRecord = commentsRequiredOf(
          commentsByUrl,
          candidate.issueUrl,
        ).some(
          (comment) =>
            !isInboundTaskCommentBody(comment.body) &&
            /^\s*From: :robot:/.test(comment.body) &&
            hasConversationCommentRecord(comment.body, conversationId),
        );
        if (hasCommentRecord)
          matchingCandidates.push({
            issueUrl: candidate.issueUrl,
            title: candidate.title,
            ...(candidate.body === undefined ? {} : { body: candidate.body }),
          });
      }
    }
    return matchingCandidates;
  }

  async searchOpenTasksRecordingCounterpartyKeys(
    searchScope: InboundTaskSearchScope,
    keys: readonly CounterpartyKey[],
    ownDomains: readonly string[],
    rules: InboundCounterpartyKeyRules,
  ): Promise<CounterpartyRecordTask[]> {
    const terms = [
      ...new Set(
        keys.flatMap((key) =>
          key.kind === 'emailDomain'
            ? [
                key.value,
                ...(isOrganizationLabelSearchable(key.value, ownDomains, rules)
                  ? [organizationLabelOfDomain(key.value)]
                  : []),
              ].filter((term): term is string => term !== null)
            : [key.value],
        ),
      ),
    ];
    if (terms.length === 0) return [];
    const items = await this.searchOpenTasksByAnyTerm(searchScope, terms, 100);
    const result: CounterpartyRecordTask[] = [];
    const openItems = items.filter((item) => item.state === 'open');
    const commentsByUrl = await this.lookUpComments(openItems);
    for (const item of items) {
      if (item.state !== 'open') continue;
      const comments = commentsRequiredOf(commentsByUrl, item.htmlUrl);
      const pieces = comments
        .filter((comment) => !isInboundTaskCommentBody(comment.body))
        .map((comment) => ({
          createdAtIso: comment.createdAtIso,
          text: comment.body,
        }));
      const recordedCounterpartyKeys: RecordedCounterpartyKey[] = [];
      for (const piece of pieces) {
        const sendTimeIso = sendTimeIsoOf(piece.text, piece.createdAtIso);
        if (sendTimeIso === null) continue;
        const extractedSendRecordKeys = sendRecordCounterpartyKeysOf(
          piece.text,
          ownDomains,
          rules,
        );
        const exactAddressKeys = keys.filter(
          (key) =>
            key.kind === 'emailAddress' &&
            recipientAddressesInSendRecordText(piece.text, key).length > 0,
        );
        const sendRecordKeys = [
          ...extractedSendRecordKeys,
          ...exactAddressKeys,
          ...(extractedSendRecordKeys.length === 0
            ? keys.filter(
                (key) =>
                  key.kind !== 'emailDomain' &&
                  key.kind !== 'emailAddress' &&
                  piece.text.toLowerCase().includes(key.value.toLowerCase()),
              )
            : []),
        ].filter(
          (key, index, allKeys) =>
            allKeys.findIndex(
              (candidate) =>
                candidate.kind === key.kind && candidate.value === key.value,
            ) === index,
        );
        for (const key of sendRecordKeys) {
          const matchingRequestedKey =
            keys.find(
              (requested) =>
                requested.kind === key.kind && requested.value === key.value,
            ) ??
            (key.kind === 'emailDomain'
              ? keys.find(
                  (requested) =>
                    requested.kind === 'emailDomain' &&
                    requested.value !== key.value &&
                    organizationLabelOfDomain(requested.value) !== null &&
                    organizationLabelOfDomain(requested.value) ===
                      organizationLabelOfDomain(key.value),
                )
              : undefined);
          if (matchingRequestedKey !== undefined) {
            const recordedCounterpartyKey: RecordedCounterpartyKey = {
              key: matchingRequestedKey,
              recordedAtIso: sendTimeIso,
              sentAtIso: sendTimeIso,
              commentCreatedAtIso: piece.createdAtIso,
            };
            Object.defineProperty(recordedCounterpartyKey, 'sentAtIso', {
              value: sendTimeIso,
              enumerable: false,
            });
            Object.defineProperty(
              recordedCounterpartyKey,
              'commentCreatedAtIso',
              {
                value: piece.createdAtIso,
                enumerable: false,
              },
            );
            const recipientAddress = recipientAddressesInSendRecordText(
              piece.text,
              key,
            )[0];
            if (recipientAddress !== undefined)
              Object.defineProperty(
                recordedCounterpartyKey,
                'recipientAddress',
                {
                  value: recipientAddress.toLowerCase(),
                  enumerable: false,
                },
              );
            recordedCounterpartyKeys.push(recordedCounterpartyKey);
          }
        }
      }
      if (recordedCounterpartyKeys.length === 0) continue;
      result.push({
        issueUrl: item.htmlUrl,
        title: item.title,
        ...(item.body === null ? {} : { body: item.body }),
        ...(item.labels === undefined ? {} : { labels: item.labels }),
        recordedCounterpartyKeys,
        replies: comments
          .filter((comment) => isInboundTaskCommentBody(comment.body))
          .flatMap((comment) => {
            const replyText = comment.body
              .replace(/^(Sender|From):/gm, '宛先:')
              .split('\n')
              .filter((line) => !line.startsWith('Conversation id: '))
              .join('\n');
            let replyKeys = counterpartyKeysInRecordText(
              replyText,
              ownDomains,
              rules,
            );
            const senderAddress = comment.body
              .match(/^(?:Sender|From):\s*([^\s]+@[^\s]+)$/m)?.[1]
              ?.toLowerCase();
            if (senderAddress !== undefined) {
              const exactSenderKey = keys.some(
                (key) =>
                  key.kind === 'emailAddress' &&
                  key.value.toLowerCase() === senderAddress,
              );
              if (exactSenderKey)
                replyKeys = replyKeys.filter(
                  (key) => key.kind !== 'emailDomain',
                );
              for (const key of keys)
                if (
                  key.kind === 'emailAddress' &&
                  key.value.toLowerCase() === senderAddress
                )
                  replyKeys.push(key);
            }
            return replyKeys.map((key) => ({
              key,
              repliedAtIso: inboundReplySentAtIsoOf(comment),
            }));
          }),
      });
    }
    return result;
  }

  async searchOpenTasksCreatedFromInboundSince(
    taskRepository: string,
    createdSinceIso: string,
  ): Promise<RecentInboundTaskSearchResult> {
    const marker =
      'Created from an inbound message by the inbound message ingest.';
    const inboundQuery = `repo:${taskRepository} is:issue is:open "${marker}" in:body created:>=${createdSinceIso}`;
    const items: SearchItem[] = [];
    for (let page = 1; page <= GITHUB_SEARCH_MAX_PAGES; page += 1) {
      const pageItems = await this.searchIssueItems(
        inboundQuery,
        100,
        page,
        'created',
      );
      items.push(...pageItems);
      if (pageItems.length < 100) break;
    }
    const matchingItems = items.filter(
      (item) =>
        item.state === 'open' &&
        item.body !== null &&
        item.body.includes(marker),
    );
    const candidates: CandidateTask[] = [];
    const failures: { item: SearchItem; error: unknown }[] = [];
    for (
      let index = 0;
      index < matchingItems.length;
      index += MAX_CONCURRENT_COMMENT_LOOKUPS
    ) {
      const batch = matchingItems.slice(
        index,
        index + MAX_CONCURRENT_COMMENT_LOOKUPS,
      );
      const results = await Promise.allSettled(
        batch.map(async (item) => {
          let comments: SearchComment[] = [];
          if (item.comments !== undefined && item.comments !== 0)
            comments = await this.issueCommentsOf(item.htmlUrl);
          return {
            issueUrl: item.htmlUrl,
            title: item.title,
            body: [item.body, ...comments.map((comment) => comment.body)]
              .filter((part): part is string => part !== null && part !== '')
              .join('\n\n'),
          };
        }),
      );
      results.forEach((result, resultIndex) => {
        if (result.status === 'fulfilled') candidates.push(result.value);
        else
          failures.push({
            item: batch[resultIndex],
            error: result.reason,
          });
      });
    }
    const rateLimitFailure = failures.find(
      ({ error }) => error instanceof InboundSearchRateLimitError,
    );
    if (rateLimitFailure !== undefined) throw rateLimitFailure.error;
    return {
      tasks: candidates,
      commentLookupFailures: failures.map(({ item, error }) => ({
        task: {
          issueUrl: item.htmlUrl,
          title: item.title,
          body: item.body ?? '',
        },
        reason: `${item.htmlUrl}: ${error instanceof Error ? error.message : String(error)}`,
      })),
    };
  }

  async searchOpenTasksRecordingSender(
    searchScope: InboundTaskSearchScope,
    senderAddress: string,
  ): Promise<CandidateTask[]> {
    const term = searchTermOf(senderAddress);
    if (term === '') return [];
    const query = `${projectSearchQualifierOf(searchScope.projectUrl)} is:issue is:open "Sender: ${term}" in:body`;
    const items: SearchItem[] = [];
    for (let page = 1; page <= GITHUB_SEARCH_MAX_PAGES; page += 1) {
      const pageItems = await this.searchIssueItems(query, 100, page);
      items.push(...pageItems);
      if (pageItems.length < 100) break;
      if (page === GITHUB_SEARCH_MAX_PAGES)
        throw new Error(
          `sender search has more than ${GITHUB_SEARCH_MAX_PAGES * 100} results for ${senderAddress}`,
        );
    }
    return this.mergeCandidateTasks(
      items.filter((item) => hasSenderRecordLine(item.body, senderAddress)),
      [],
    );
  }

  async taskRecordsConversation(
    candidate: CandidateTask,
    conversationKey: string,
  ): Promise<boolean> {
    if (conversationKey.trim() === '') return false;
    if (
      hasConversationRecordLine(candidate.body ?? null, conversationKey) ||
      hasConversationSpaceRecordLine(candidate.body ?? null, conversationKey)
    )
      return true;
    const comments = await this.issueCommentsOf(candidate.issueUrl);
    return comments.some(
      (comment) =>
        !isInboundTaskCommentBody(comment.body) &&
        hasConversationCommentRecord(comment.body, conversationKey),
    );
  }

  async filterTasksRecordingConversation(
    candidates: CandidateTask[],
    conversationKey: string,
  ): Promise<CandidateTask[]> {
    const candidatesNeedingLookup = candidates.filter(
      (candidate) =>
        !hasConversationRecordLine(candidate.body ?? null, conversationKey) &&
        !hasConversationSpaceRecordLine(
          candidate.body ?? null,
          conversationKey,
        ),
    );
    if (candidatesNeedingLookup.length === 0) return candidates;
    const lookups = await this.lookUpIssueData(
      candidatesNeedingLookup.map((candidate) => ({
        htmlUrl: candidate.issueUrl,
        body: undefined,
      })),
      new Map(),
      new Map(),
      false,
      true,
    );
    const recordedIssueUrls = new Set(
      candidatesNeedingLookup
        .filter((candidate) =>
          (lookups.get(candidate.issueUrl)?.comments ?? []).some(
            (comment) =>
              !isInboundTaskCommentBody(comment.body) &&
              hasConversationCommentRecord(comment.body, conversationKey),
          ),
        )
        .map((candidate) => candidate.issueUrl),
    );
    return candidates.filter(
      (candidate) =>
        hasConversationRecordLine(candidate.body ?? null, conversationKey) ||
        hasConversationSpaceRecordLine(
          candidate.body ?? null,
          conversationKey,
        ) ||
        recordedIssueUrls.has(candidate.issueUrl),
    );
  }

  async searchOpenTasksMentioningSentMessages(
    searchScope: InboundTaskSearchScope,
    sentMessages: SentMessage[],
    options?: { rootConversationId?: string },
  ): Promise<CandidateTask[]> {
    return this.searchOpenTasksMentioningSentMessagesInternal(
      searchScope,
      sentMessages,
      options?.rootConversationId,
    );
  }

  async searchOpenTasksMentioningConversationAfterSentMessages(
    searchScope: InboundTaskSearchScope,
    conversationId: string,
    sentMessages: SentMessage[],
  ): Promise<CandidateTask[]> {
    if (sentMessages.length === 0 || conversationId.trim() === '') return [];
    return this.searchOpenTasksMentioningSentMessagesInternal(
      searchScope,
      sentMessages,
      undefined,
      conversationId,
    );
  }

  private async searchOpenTasksMentioningSentMessagesInternal(
    searchScope: InboundTaskSearchScope,
    sentMessages: SentMessage[],
    rootConversationId?: string,
    conversationId?: string,
  ): Promise<CandidateTask[]> {
    if (sentMessages.length === 0) return [];
    const itemsByUrl = new Map<string, SearchItem>();
    const commentsByUrl = new Map<string, SearchComment[]>();
    const mentionDecidingBodiesByUrl = new Map<string, string[]>();
    const creationBodyUnknownUrls = new Set<string>();
    const unmatchedSentMessageWarnings = new Set<string>();
    const conversationMentionedIssueUrls = new Set<string>();
    const mentions: SentMessageMention[] = [];
    const recipientRecordsBySentMessageId = new Map<
      string,
      { sentMessage: SentMessage; candidates: RecipientRecordCandidate[] }
    >();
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
        searchScope,
        [
          ...batch.map(({ sentMessageId }) => sentMessageId),
          ...new Set(
            batch.flatMap(({ recipientAddresses }) => recipientAddresses ?? []),
          ),
          ...(conversationId === undefined ? [] : [conversationId]),
        ],
        100,
      );
      const itemLookups = await this.lookUpCandidateItems(
        items.filter((item) => item.state === 'open'),
        commentsByUrl,
        mentionDecidingBodiesByUrl,
      );
      for (const item of items) {
        if (item.state !== 'open') continue;
        itemsByUrl.set(item.htmlUrl, item);
        const itemLookup = itemLookups.get(item.htmlUrl);
        const prefetched =
          itemLookup === undefined
            ? undefined
            : valueOfSettledLookup(itemLookup);
        let comments = commentsByUrl.get(item.htmlUrl);
        if (comments === undefined) {
          comments =
            prefetched?.comments ?? (await this.issueCommentsOf(item.htmlUrl));
          commentsByUrl.set(item.htmlUrl, comments);
        }
        const body = item.body;
        if (body !== null) {
          const mentionDecidingBodies = await this.mentionDecidingBodiesOf(
            item.htmlUrl,
            body,
            mentionDecidingBodiesByUrl,
            creationBodyUnknownUrls,
            prefetched?.bodyEdits,
          );
          if (conversationId === undefined) {
            const recipientRecordPieces: TimedRecordText[] = [
              {
                createdAtIso: item.createdAtIso,
                text: mentionDecidingBodies.join('\n'),
              },
              ...comments
                .filter((comment) => !isInboundTaskCommentBody(comment.body))
                .map((comment) => ({
                  createdAtIso: comment.createdAtIso,
                  text: comment.body,
                })),
            ];
            for (const sentMessage of batch) {
              const { sentMessageId } = sentMessage;
              const completedAtIso = recipientRecordCompletedAtOf(
                recipientRecordPieces,
                sentMessage,
              );
              if (completedAtIso !== null) {
                const record = recipientRecordsBySentMessageId.get(
                  sentMessageId,
                ) ?? { sentMessage, candidates: [] };
                record.candidates.push({
                  issueUrl: item.htmlUrl,
                  recordCompletedAtIso: completedAtIso,
                });
                recipientRecordsBySentMessageId.set(sentMessageId, record);
              }
              const isMentioned = mentionDecidingBodies.some(
                (bodyText) =>
                  mentionsSentMessageId(bodyText, sentMessageId) &&
                  (sentMessageId !== rootConversationId ||
                    hasSentTableRecordForMessageId(bodyText, sentMessageId) ||
                    hasConversationRecordLine(bodyText, sentMessageId) ||
                    hasConversationSpaceRecordLine(bodyText, sentMessageId)),
              );
              if (isMentioned)
                mentions.push({
                  sentMessageId,
                  issueUrl: item.htmlUrl,
                  mentionedAtIso: item.createdAtIso,
                });
              else if (creationBodyUnknownUrls.has(item.htmlUrl)) {
                const warningKey = `${item.htmlUrl}\u0000${sentMessageId}`;
                if (!unmatchedSentMessageWarnings.has(warningKey)) {
                  console.warn(
                    `GhCliInboundTaskRepository: sent-message ID ${sentMessageId} is not mentioned in any known body revision or the current body of ${item.htmlUrl}, and the oldest body edit has no recorded diff, so whether the creation-time body mentioned it is unknown`,
                  );
                  unmatchedSentMessageWarnings.add(warningKey);
                }
              }
            }
          }
          if (
            conversationId !== undefined &&
            conversationId.trim() !== '' &&
            mentionDecidingBodies.some((bodyText) =>
              mentionsSentMessageId(bodyText, conversationId),
            )
          ) {
            for (const sentMessage of batch) {
              if (
                isMentionedAtOrAfterSentMessage(sentMessage, item.createdAtIso)
              ) {
                conversationMentionedIssueUrls.add(item.htmlUrl);
                mentions.push({
                  sentMessageId: sentMessage.sentMessageId,
                  issueUrl: item.htmlUrl,
                  mentionedAtIso: item.createdAtIso,
                });
              }
            }
          }
        }
        for (const comment of comments) {
          if (isInboundTaskCommentBody(comment.body)) continue;
          if (conversationId === undefined) {
            for (const sentMessage of batch) {
              const { sentMessageId } = sentMessage;
              const isRootSentMessage =
                sentMessageId === rootConversationId &&
                rootConversationId !== undefined;
              if (
                mentionsSentMessageId(comment.body, sentMessageId) &&
                (!isRootSentMessage ||
                  hasConversationCommentRecord(
                    comment.body,
                    rootConversationId,
                  ) ||
                  (/^\s*From: :robot:/.test(comment.body) &&
                    hasSentTableRecordForMessageId(
                      comment.body,
                      rootConversationId,
                    )))
              )
                mentions.push({
                  sentMessageId,
                  issueUrl: item.htmlUrl,
                  mentionedAtIso: isSentMessageRecordedByRecipientAndTime(
                    comment.body,
                    sentMessage,
                  )
                    ? sentMessage.sentAtIso
                    : comment.createdAtIso,
                });
            }
          }
          if (
            conversationId !== undefined &&
            conversationId.trim() !== '' &&
            mentionsSentMessageId(comment.body, conversationId)
          ) {
            for (const sentMessage of batch) {
              if (
                isMentionedAtOrAfterSentMessage(
                  sentMessage,
                  comment.createdAtIso,
                )
              ) {
                conversationMentionedIssueUrls.add(item.htmlUrl);
                mentions.push({
                  sentMessageId: sentMessage.sentMessageId,
                  issueUrl: item.htmlUrl,
                  mentionedAtIso: comment.createdAtIso,
                });
              }
            }
          }
        }
      }
    }
    const recipientOwnedSentMessageIdsByUrl = new Map<string, string[]>();
    for (const {
      sentMessage,
      candidates,
    } of recipientRecordsBySentMessageId.values()) {
      const issueUrl = recipientRecordOwnerOf(candidates);
      if (issueUrl === null) {
        console.warn(
          `GhCliInboundTaskRepository: sent message ${sentMessage.sentMessageId} to its recipient at ${sentMessage.sentAtIso} is recorded by ${candidates.length} open tasks (${candidates.map((candidate) => candidate.issueUrl).join(', ')}) and none of them recorded it first; none is attributed by the recipient and send time`,
        );
        continue;
      }
      mentions.push({
        sentMessageId: sentMessage.sentMessageId,
        issueUrl,
        mentionedAtIso: sentMessage.sentAtIso,
      });
      const sentMessageIds =
        recipientOwnedSentMessageIdsByUrl.get(issueUrl) ?? [];
      sentMessageIds.push(sentMessage.sentMessageId);
      recipientOwnedSentMessageIdsByUrl.set(issueUrl, sentMessageIds);
    }
    const owners = new Set(sentMessageOwnersOf(sentMessages, mentions));
    return [...itemsByUrl.values()]
      .filter(
        (item) =>
          owners.has(item.htmlUrl) ||
          conversationMentionedIssueUrls.has(item.htmlUrl),
      )
      .map((item) => {
        const mentionTexts = [
          ...(mentionDecidingBodiesByUrl.get(item.htmlUrl) ?? []),
          ...commentsRequiredOf(commentsByUrl, item.htmlUrl)
            .filter((comment) => !isInboundTaskCommentBody(comment.body))
            .map((comment) => comment.body),
        ];
        const mentionedIds =
          conversationId === undefined
            ? [
                ...new Set(
                  mentions
                    .filter((mention) => mention.issueUrl === item.htmlUrl)
                    .map((mention) => mention.sentMessageId),
                ),
              ]
            : [conversationId];
        const mentionExcerpts = mentionedIds.flatMap((mentionedId) =>
          mentionTexts.flatMap((text) => mentionExcerptsOf(text, mentionedId)),
        );
        const task: CandidateTask = {
          issueUrl: item.htmlUrl,
          title: item.title,
        };
        if (item.body !== null) task.body = item.body;
        const recipientRecordedSentMessageIds =
          recipientOwnedSentMessageIdsByUrl.get(item.htmlUrl);
        if (recipientRecordedSentMessageIds !== undefined)
          task.recipientRecordedSentMessageIds =
            recipientRecordedSentMessageIds;
        task.mentionExcerpts = [...new Set(mentionExcerpts)].slice(0, 5);
        return task;
      });
  }

  private async lookUpCandidateItems(
    items: SearchItem[],
    commentsByUrl: ReadonlyMap<string, SearchComment[]>,
    mentionDecidingBodiesByUrl: ReadonlyMap<string, string[]>,
  ): Promise<Map<string, SettledLookup<CandidateItemLookup> | undefined>> {
    const missing = items.filter(
      (item) =>
        !commentsByUrl.has(item.htmlUrl) ||
        (item.body !== null && !mentionDecidingBodiesByUrl.has(item.htmlUrl)),
    );
    const result = new Map<
      string,
      SettledLookup<CandidateItemLookup> | undefined
    >();
    const lookups = await this.lookUpIssueData(
      missing,
      commentsByUrl,
      mentionDecidingBodiesByUrl,
    );
    for (const item of items) {
      const lookup = lookups.get(item.htmlUrl);
      if (lookup !== undefined)
        result.set(item.htmlUrl, {
          ok: true,
          value: {
            comments:
              lookup.comments ??
              commentsRequiredOf(commentsByUrl, item.htmlUrl),
            bodyEdits: lookup.bodyEdits,
          },
        });
      else if (commentsByUrl.has(item.htmlUrl))
        result.set(item.htmlUrl, {
          ok: true,
          value: {
            comments: commentsRequiredOf(commentsByUrl, item.htmlUrl),
            bodyEdits: undefined,
          },
        });
    }
    return result;
  }

  private async lookUpComments(
    items: readonly { htmlUrl: string }[],
  ): Promise<Map<string, SearchComment[]>> {
    const result = new Map<string, SearchComment[]>();
    const lookups = await this.lookUpIssueData(
      items,
      new Map(),
      new Map(),
      false,
    );
    for (const item of items) {
      const comments = lookups.get(item.htmlUrl)?.comments;
      if (comments !== undefined) result.set(item.htmlUrl, comments);
    }
    return result;
  }

  private async lookUpIssueData(
    items: readonly { htmlUrl: string; body?: string | null }[],
    commentsByUrl: ReadonlyMap<string, SearchComment[]>,
    mentionDecidingBodiesByUrl: ReadonlyMap<string, string[]>,
    includeBodyEdits = true,
    includeIssueText = false,
    forceBatched = false,
  ): Promise<Map<string, BatchedIssueLookup>> {
    const missing = items.filter((item) => {
      const needsComments = !commentsByUrl.has(item.htmlUrl);
      const needsEdits =
        includeBodyEdits &&
        item.body !== null &&
        item.body !== undefined &&
        !mentionDecidingBodiesByUrl.has(item.htmlUrl);
      return needsComments || needsEdits;
    });
    if (missing.length === 0) return new Map();
    const fetchOne = async (
      item: (typeof missing)[number],
    ): Promise<BatchedIssueLookup> => {
      const comments =
        commentsByUrl.get(item.htmlUrl) ??
        (await this.issueCommentsOf(item.htmlUrl));
      const bodyEdits =
        includeBodyEdits &&
        item.body !== null &&
        item.body !== undefined &&
        !mentionDecidingBodiesByUrl.has(item.htmlUrl)
          ? await this.issueBodyEditsOf(item.htmlUrl)
          : undefined;
      return {
        issueUrl: item.htmlUrl,
        title: undefined,
        body: undefined,
        comments,
        bodyEdits,
      };
    };
    if (missing.length === 1 && !forceBatched) {
      const result = await runWithConcurrencyLimit(missing, 1, fetchOne, {
        stopLaunchingOnFailure: true,
      });
      const lookup = result[0];
      if (lookup === undefined) throw new Error('lookup did not start');
      return new Map([[missing[0].htmlUrl, valueOfSettledLookup(lookup)]]);
    }
    const batches: (typeof missing)[] = [];
    for (
      let index = 0;
      index < missing.length;
      index += ISSUE_LOOKUP_BATCH_SIZE
    )
      batches.push(missing.slice(index, index + ISSUE_LOOKUP_BATCH_SIZE));
    const batchResults = await runWithConcurrencyLimit(
      batches,
      GITHUB_LOOKUP_MAX_CONCURRENT_REQUESTS,
      (batch) =>
        this.batchedIssueDataOf(
          batch,
          commentsByUrl,
          mentionDecidingBodiesByUrl,
          includeBodyEdits,
          includeIssueText,
        ),
      { stopLaunchingOnFailure: true },
    );
    const pageLookups: BatchedIssuePageLookup[] = [];
    for (const batchResult of batchResults) {
      if (batchResult === undefined) continue;
      pageLookups.push(...valueOfSettledLookup(batchResult));
    }
    const commentPages = pageLookups.filter(
      (lookup) => lookup.commentsPage?.hasNextPage === true,
    );
    const commentResults = await runWithConcurrencyLimit(
      commentPages,
      GITHUB_LOOKUP_MAX_CONCURRENT_REQUESTS,
      async (lookup) => {
        const initialPage = lookup.commentsPage;
        if (initialPage === undefined)
          throw new Error(`comments lookup is missing for ${lookup.issueUrl}`);
        let comments = initialPage.comments;
        let cursor = initialPage.endCursor;
        let hasNextPage = initialPage.hasNextPage;
        while (hasNextPage) {
          if (cursor === null)
            throw new Error(
              `gh batched comments lookup returned an invalid cursor for ${lookup.issueUrl}`,
            );
          const page = await this.batchedIssueCommentsPageOf(
            lookup.issueUrl,
            cursor,
          );
          comments = [...comments, ...page.comments];
          lookup.commentsPage = page;
          cursor = page.endCursor;
          hasNextPage = page.hasNextPage;
        }
        return { issueUrl: lookup.issueUrl, comments };
      },
      { stopLaunchingOnFailure: true },
    );
    const resolvedCommentsByUrl = new Map<string, SearchComment[]>();
    for (const lookup of pageLookups) {
      const commentsPage = lookup.commentsPage;
      if (commentsPage !== undefined && !commentsPage.hasNextPage) {
        resolvedCommentsByUrl.set(lookup.issueUrl, commentsPage.comments);
      }
    }
    for (const result of commentResults) {
      if (result !== undefined) {
        const commentLookup = valueOfSettledLookup(result);
        resolvedCommentsByUrl.set(
          commentLookup.issueUrl,
          commentLookup.comments,
        );
      }
    }
    const bodyEditFallbacks = pageLookups.filter(
      (lookup) => lookup.bodyEditsPage?.needsFallback === true,
    );
    const bodyEditResults = await runWithConcurrencyLimit(
      bodyEditFallbacks,
      GITHUB_LOOKUP_MAX_CONCURRENT_REQUESTS,
      async (lookup) => ({
        issueUrl: lookup.issueUrl,
        bodyEdits: await this.cachedIssueBodyEditsOf(
          lookup.issueUrl,
          lookup.bodyEditsPage?.fetch.firstPageTotalCount ?? 0,
        ),
      }),
      { stopLaunchingOnFailure: true },
    );
    const bodyEditsByUrl = new Map<string, IssueBodyEditsFetch>();
    for (const lookup of pageLookups) {
      if (
        lookup.bodyEditsPage !== undefined &&
        !lookup.bodyEditsPage.needsFallback
      )
        bodyEditsByUrl.set(lookup.issueUrl, lookup.bodyEditsPage.fetch);
    }
    for (const result of bodyEditResults) {
      if (result !== undefined) {
        const bodyEditLookup = valueOfSettledLookup(result);
        bodyEditsByUrl.set(bodyEditLookup.issueUrl, bodyEditLookup.bodyEdits);
      }
    }
    const result = new Map<string, BatchedIssueLookup>();
    for (const lookup of pageLookups) {
      result.set(lookup.issueUrl, {
        issueUrl: lookup.issueUrl,
        title: lookup.title,
        body: lookup.body,
        comments: resolvedCommentsByUrl.get(lookup.issueUrl),
        bodyEdits: bodyEditsByUrl.get(lookup.issueUrl),
      });
    }
    return result;
  }

  private async batchedIssueDataOf(
    items: readonly { htmlUrl: string; body?: string | null }[],
    commentsByUrl: ReadonlyMap<string, SearchComment[]>,
    mentionDecidingBodiesByUrl: ReadonlyMap<string, string[]>,
    includeBodyEdits: boolean,
    includeIssueText: boolean,
  ): Promise<BatchedIssuePageLookup[]> {
    const aliases = items.map((item, index) => {
      const { repository, number } = issueRepositoryAndNumberOf(item.htmlUrl);
      const [owner, repo] = repository.split('/');
      const selections = [
        includeIssueText ? 'title body' : '',
        !commentsByUrl.has(item.htmlUrl)
          ? 'comments(first:100){totalCount pageInfo{hasNextPage endCursor} nodes{body createdAt}}'
          : '',
        includeBodyEdits &&
        item.body !== null &&
        item.body !== undefined &&
        !mentionDecidingBodiesByUrl.has(item.htmlUrl)
          ? 'userContentEdits(last:1){totalCount nodes{createdAt diff}}'
          : '',
      ]
        .filter((selection) => selection !== '')
        .join(' ');
      return `i${index}: repository(owner:"${owner}",name:"${repo}"){issue(number:${number}){${selections}}}`;
    });
    const result = await this.commandRunner.runCommand('gh', [
      'api',
      'graphql',
      '-f',
      `query={${aliases.join(' ')}}`,
    ]);
    if (result.exitCode !== 0) {
      const message = failureMessageOf('gh batched issue lookup', result);
      if (isSearchRateLimitStderr(result.stderr))
        throw new InboundSearchRateLimitError(
          message,
          rateLimitResetEpochSecondsOf(result.stderr) ??
            (await this.rateLimitResetEpochSeconds('graphql')),
        );
      throw new Error(message);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      throw new Error('gh batched issue lookup returned malformed JSON');
    }
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('data' in parsed) ||
      typeof parsed.data !== 'object' ||
      parsed.data === null
    )
      throw new Error('gh batched issue lookup returned an unexpected shape');
    const data = recordOf(parsed.data, 'gh batched issue lookup data');
    return items.map((item, index) => {
      const alias = recordOf(
        data[`i${index}`],
        `gh batched issue ${item.htmlUrl}`,
      );
      if (
        !('issue' in alias) ||
        typeof alias.issue !== 'object' ||
        alias.issue === null
      )
        throw new Error(
          `gh batched issue lookup returned no issue for ${item.htmlUrl}`,
        );
      const issue = recordOf(alias.issue, `gh batched issue ${item.htmlUrl}`);
      const title =
        includeIssueText && typeof issue.title === 'string'
          ? issue.title
          : undefined;
      const body =
        includeIssueText &&
        (typeof issue.body === 'string' || issue.body === null)
          ? issue.body
          : undefined;
      let commentsPage:
        | {
            comments: SearchComment[];
            hasNextPage: boolean;
            endCursor: string | null;
          }
        | undefined;
      if (!commentsByUrl.has(item.htmlUrl)) {
        commentsPage = this.batchedCommentsOf(issue.comments, item.htmlUrl);
      }
      let bodyEditsPage:
        { fetch: IssueBodyEditsFetch; needsFallback: boolean } | undefined;
      if (
        includeBodyEdits &&
        item.body !== null &&
        item.body !== undefined &&
        !mentionDecidingBodiesByUrl.has(item.htmlUrl)
      ) {
        bodyEditsPage = this.batchedBodyEditsOf(
          issue.userContentEdits,
          item.htmlUrl,
        );
      }
      return {
        issueUrl: item.htmlUrl,
        title,
        body,
        commentsPage,
        bodyEditsPage,
      };
    });
  }

  private async batchedIssueCommentsPageOf(
    issueUrl: string,
    cursor: string,
  ): Promise<{
    comments: SearchComment[];
    hasNextPage: boolean;
    endCursor: string | null;
  }> {
    const { repository, number } = issueRepositoryAndNumberOf(issueUrl);
    const [owner, repo] = repository.split('/');
    const result = await this.commandRunner.runCommand('gh', [
      'api',
      'graphql',
      '-f',
      `query={i0: repository(owner:"${owner}",name:"${repo}"){issue(number:${number}){comments(first:100,after:"${cursor}"){totalCount pageInfo{hasNextPage endCursor} nodes{body createdAt}}}}}`,
    ]);
    if (result.exitCode !== 0) {
      const message = failureMessageOf('gh batched comments lookup', result);
      if (isSearchRateLimitStderr(result.stderr))
        throw new InboundSearchRateLimitError(
          message,
          rateLimitResetEpochSecondsOf(result.stderr) ??
            (await this.rateLimitResetEpochSeconds('graphql')),
        );
      throw new Error(message);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      throw new Error('gh batched comments lookup returned malformed JSON');
    }
    if (typeof parsed !== 'object' || parsed === null || !('data' in parsed))
      throw new Error(
        'gh batched comments lookup returned an unexpected shape',
      );
    const data = recordOf(parsed.data, 'gh batched comments lookup data');
    const alias = recordOf(data.i0, 'gh batched comments lookup alias');
    const issue = recordOf(alias.issue, 'gh batched comments lookup issue');
    return this.batchedCommentsOf(issue.comments, issueUrl);
  }

  private batchedCommentsOf(
    value: unknown,
    issueUrl: string,
  ): {
    comments: SearchComment[];
    hasNextPage: boolean;
    endCursor: string | null;
  } {
    if (typeof value !== 'object' || value === null)
      throw new Error(
        `gh batched comments lookup returned an unexpected shape for ${issueUrl}`,
      );
    const comments = recordOf(value, `comments for ${issueUrl}`);
    const pageInfo = comments.pageInfo;
    if (
      typeof comments.totalCount !== 'number' ||
      typeof pageInfo !== 'object' ||
      pageInfo === null ||
      !Array.isArray(comments.nodes)
    )
      throw new Error(
        `gh batched comments lookup returned an unexpected shape for ${issueUrl}`,
      );
    const info = recordOf(pageInfo, `comment pageInfo for ${issueUrl}`);
    if (
      typeof info.hasNextPage !== 'boolean' ||
      (typeof info.endCursor !== 'string' && info.endCursor !== null)
    )
      throw new Error(
        `gh batched comments lookup returned an unexpected pageInfo for ${issueUrl}`,
      );
    const nodes = comments.nodes.map((node: unknown) => {
      const comment = recordOf(node, `comment node for ${issueUrl}`);
      if (
        typeof comment.body !== 'string' ||
        typeof comment.createdAt !== 'string'
      )
        throw new Error(
          `gh batched comments lookup returned a malformed node for ${issueUrl}`,
        );
      return { body: comment.body, createdAtIso: comment.createdAt };
    });
    return {
      comments: nodes,
      hasNextPage: info.hasNextPage,
      endCursor: info.endCursor,
    };
  }

  private batchedBodyEditsOf(
    value: unknown,
    issueUrl: string,
  ): { fetch: IssueBodyEditsFetch; needsFallback: boolean } {
    if (value === null)
      return {
        fetch: { edits: [], firstPageTotalCount: 0, oldest: null },
        needsFallback: false,
      };
    if (
      typeof value !== 'object' ||
      value === null ||
      !('totalCount' in value) ||
      typeof value.totalCount !== 'number'
    )
      throw new Error(
        `gh batched body edits lookup returned an unexpected shape for ${issueUrl}`,
      );
    if (value.totalCount === 0)
      return {
        fetch: { edits: [], firstPageTotalCount: 0, oldest: null },
        needsFallback: false,
      };
    if (!('nodes' in value) || !Array.isArray(value.nodes))
      throw new Error(
        `gh batched body edits lookup returned an unexpected shape for ${issueUrl}`,
      );
    const nodes = value.nodes.map((node: unknown) => {
      const edit = issueBodyEditNodeOf(node);
      if (edit === null)
        throw new Error(
          `gh batched body edits lookup returned a malformed node for ${issueUrl}`,
        );
      return edit;
    });
    const oldest = nodes[0] ?? null;
    return {
      fetch: {
        edits: nodes,
        firstPageTotalCount: value.totalCount,
        oldest,
      },
      needsFallback:
        value.totalCount > 1000 || oldest?.diff === null || oldest === null,
    };
  }

  private cachedIssueBodyEditsOf(
    htmlUrl: string,
    totalCount: number,
  ): Promise<IssueBodyEditsFetch> {
    const key = `${htmlUrl} ${totalCount}`;
    const cached = this.issueBodyEditsCache.get(key);
    if (cached !== undefined) return cached;
    const fetched = this.issueBodyEditsOf(htmlUrl);
    this.issueBodyEditsCache.set(key, fetched);
    fetched.catch(() => this.issueBodyEditsCache.delete(key));
    return fetched;
  }

  private async issueBodyEditsOf(
    htmlUrl: string,
    initialPage?: {
      fetch: IssueBodyEditsFetch;
      hasNextPage: boolean;
      endCursor?: string | null;
    },
  ): Promise<IssueBodyEditsFetch> {
    const { repository, number } = issueRepositoryAndNumberOf(htmlUrl);
    const [owner, repo] = repository.split('/');
    let oldest: IssueBodyEdit | null = initialPage?.fetch.oldest ?? null;
    const edits: IssueBodyEdit[] = initialPage?.fetch.edits ?? [];
    let rawNodeCount = edits.length;
    let firstPageTotalCount = initialPage?.fetch.firstPageTotalCount ?? 0;
    let cursor: string | null = initialPage?.endCursor ?? null;
    for (let page = initialPage === undefined ? 1 : 2; ; page += 1) {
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
      if (result.exitCode !== 0) {
        const message = failureMessageOf('gh issue body edit lookup', result);
        if (isSearchRateLimitStderr(result.stderr))
          throw new InboundSearchRateLimitError(
            message,
            rateLimitResetEpochSecondsOf(result.stderr) ??
              (await this.rateLimitResetEpochSeconds('graphql')),
          );
        throw new Error(message);
      }
      const editsPage = issueBodyEditsPageOfResponse(result.stdout);
      if (editsPage === null)
        throw new Error(
          'gh issue body edit lookup returned no userContentEdits page',
        );
      if (page === 1) firstPageTotalCount = editsPage.totalCount;
      rawNodeCount += editsPage.rawNodeCount;
      edits.push(...editsPage.nodes);
      for (const edit of editsPage.nodes)
        if (oldest === null || edit.createdAtIso < oldest.createdAtIso)
          oldest = edit;
      if (!editsPage.hasNextPage || editsPage.endCursor === null) break;
      cursor = editsPage.endCursor;
    }
    if (firstPageTotalCount !== 0 && rawNodeCount === 0)
      throw new Error(
        `gh issue body edit lookup of ${htmlUrl} returned no edit nodes for a non-zero totalCount`,
      );
    return { edits, firstPageTotalCount, oldest };
  }

  private async mentionDecidingBodiesOf(
    htmlUrl: string,
    currentBody: string,
    cache: Map<string, string[]>,
    creationBodyUnknownUrls: Set<string>,
    prefetchedBodyEdits?: IssueBodyEditsFetch,
  ): Promise<string[]> {
    const cached = cache.get(htmlUrl);
    if (cached !== undefined) return cached;
    const { edits, firstPageTotalCount, oldest } =
      prefetchedBodyEdits ?? (await this.issueBodyEditsOf(htmlUrl));
    const mentionDecidingBodies =
      firstPageTotalCount === 0
        ? [currentBody]
        : oldest?.diff === null
          ? [
              ...edits.flatMap((edit) =>
                edit.diff === null ? [] : [edit.diff],
              ),
              currentBody,
            ]
          : oldest === null
            ? [currentBody]
            : [oldest.diff];
    if (firstPageTotalCount !== 0 && oldest?.diff === null)
      creationBodyUnknownUrls.add(htmlUrl);
    if (firstPageTotalCount !== 0 && oldest?.diff === null)
      console.warn(
        `GhCliInboundTaskRepository: the oldest body edit of ${htmlUrl} has no recorded diff (${edits.filter((edit) => edit.diff === null).length} of ${edits.length} edits have no diff), so the creation-time body is unknown and the mention is decided from every known revision and the current body`,
      );
    cache.set(htmlUrl, mentionDecidingBodies);
    return mentionDecidingBodies;
  }

  private async issueBodyOf(htmlUrl: string): Promise<string | null> {
    const { repository, number } = issueRepositoryAndNumberOf(htmlUrl);
    const result = await this.commandRunner.runCommand('gh', [
      'api',
      `repos/${repository}/issues/${number}`,
    ]);
    if (result.exitCode !== 0) {
      if (isSearchRateLimitStderr(result.stderr))
        throw await this.rateLimitErrorOf('gh issue lookup', result, 'core');
      throw new Error(failureMessageOf('gh issue lookup', result));
    }
    const parsed: unknown = JSON.parse(result.stdout);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('body' in parsed) ||
      (typeof parsed.body !== 'string' && parsed.body !== null)
    )
      throw new Error('gh issue lookup returned an unexpected shape');
    return parsed.body;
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

  private async filterItemsMentioningTerm(
    items: SearchItem[],
    term: string,
    searchInTitle: boolean,
    includeInboundWrittenComments: boolean,
    matchAsCounterpartyName: boolean,
  ): Promise<SearchItem[]> {
    return this.filterItemsMentioningAnyTerm(
      items,
      [term],
      searchInTitle,
      includeInboundWrittenComments,
      matchAsCounterpartyName,
    );
  }

  private async filterItemsMentioningAnyTerm(
    items: SearchItem[],
    terms: string[],
    searchInTitle: boolean,
    includeInboundWrittenComments = false,
    matchAsCounterpartyName = false,
  ): Promise<SearchItem[]> {
    const filteredItems: SearchItem[] = [];
    const commentItems = items.filter(
      (item) =>
        !terms.some((term) =>
          itemMentionsTerm(item, term, searchInTitle, matchAsCounterpartyName),
        ),
    );
    const commentsByUrl = await this.lookUpComments(commentItems);
    for (const item of items) {
      if (
        terms.some((term) =>
          itemMentionsTerm(item, term, searchInTitle, matchAsCounterpartyName),
        )
      ) {
        filteredItems.push(item);
        continue;
      }
      const comments = commentsRequiredOf(commentsByUrl, item.htmlUrl);
      if (
        comments.some(
          (comment) =>
            (includeInboundWrittenComments ||
              !isInboundTaskCommentBody(comment.body)) &&
            terms.some((term) =>
              itemMentionsTerm(
                { ...item, body: comment.body },
                term,
                false,
                matchAsCounterpartyName,
              ),
            ),
        )
      ) {
        filteredItems.push(item);
      }
    }
    return filteredItems;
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
      if (!('state' in item) || item.state !== 'open') continue;
      if (item.title === input.title)
        return { issueUrl: item.html_url, title: item.title };
    }
    return null;
  }

  private async searchOpenTasksByTerm(
    searchScope: InboundTaskSearchScope,
    searchText: string,
    perPage: number,
    searchInBody = true,
    searchOpenOnly = true,
    searchInTitle = false,
    searchInComments = false,
  ): Promise<SearchItem[]> {
    const term = searchTermOf(searchText);
    if (term === '') return [];
    const searchFields = [
      ...(searchInTitle ? ['title', 'body'] : searchInBody ? ['body'] : []),
      ...(searchInComments ? ['comments'] : []),
    ];
    const searchFieldQualifier =
      searchFields.length === 0 ? '' : ` in:${searchFields.join(',')}`;
    const query = `${projectSearchQualifierOf(searchScope.projectUrl)} is:issue${
      searchOpenOnly ? ' is:open' : ''
    } "${term}"${searchFieldQualifier}`;
    if (perPage <= 100) return this.searchIssueItems(query, perPage);

    const items: SearchItem[] = [];
    const pageSize = 100;
    const pageCount = Math.ceil(perPage / pageSize);
    for (let page = 1; page <= pageCount; page += 1) {
      const pageItems = await this.searchIssueItems(query, pageSize, page);
      items.push(...pageItems);
      if (pageItems.length < pageSize || items.length >= perPage) break;
    }
    return items.slice(0, perPage);
  }

  private async searchOpenTasksByAnyTerm(
    searchScope: InboundTaskSearchScope,
    searchTexts: string[],
    perPage: number,
  ): Promise<SearchItem[]> {
    const terms = searchTexts.map(searchTermOf).filter((term) => term !== '');
    if (terms.length === 0) return [];
    const qualifier = projectSearchQualifierOf(searchScope.projectUrl);
    const prefix = `${qualifier} is:issue is:open (`;
    const items: SearchItem[] = [];
    const seenUrls = new Set<string>();
    for (const chunk of searchTermChunksOf(prefix, terms)) {
      const query = `${prefix}${chunk.map((term) => `"${term}"`).join(' OR ')})`;
      for (let page = 1; ; page += 1) {
        if (page > GITHUB_SEARCH_MAX_PAGES)
          throw new Error(
            `sent-record search has more than ${GITHUB_SEARCH_MAX_PAGES * perPage} results for ${chunk.length} search terms`,
          );
        const pageItems = await this.searchIssueItems(query, perPage, page);
        for (const item of pageItems) {
          if (seenUrls.has(item.htmlUrl)) continue;
          seenUrls.add(item.htmlUrl);
          items.push(item);
        }
        if (pageItems.length < perPage) break;
      }
    }
    return items;
  }

  private async searchIssueItems(
    query: string,
    perPage: number,
    page?: number,
    sort: 'updated' | 'created' = 'updated',
  ): Promise<SearchItem[]> {
    while (true) {
      await this.searchPacer.beforeRequest();
      const result = await this.commandRunner.runCommand('gh', [
        'api',
        '-X',
        'GET',
        'search/issues',
        '-f',
        `q=${query}`,
        '-f',
        `sort=${sort}`,
        '-f',
        'order=desc',
        '-f',
        `per_page=${perPage}`,
        ...(page === undefined ? [] : ['-f', `page=${page}`]),
      ]);
      if (result.exitCode !== 0) {
        const message = failureMessageOf('gh search', result);
        if (isSearchRateLimitStderr(result.stderr)) {
          const resetAtEpochSeconds =
            rateLimitResetEpochSecondsOf(result.stderr) ??
            (await this.rateLimitResetEpochSeconds('search'));
          const waitMilliseconds = searchRateLimitWaitMillisecondsOf({
            resetAtEpochSeconds,
            nowMilliseconds: this.searchPacer.now(),
          });
          console.warn(
            `GhCliInboundTaskRepository: the GitHub search API rate limit was reached on search page ${page ?? 1}; waiting ${Math.ceil(waitMilliseconds / 1000)} seconds before retrying the search`,
          );
          this.searchPacer.holdFor(waitMilliseconds);
          await this.searchPacer.sleep(waitMilliseconds);
          continue;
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
          ('body' in item &&
            item.body !== null &&
            typeof item.body !== 'string')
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
            'state' in item &&
            (item.state === 'open' || item.state === 'closed')
              ? item.state
              : undefined,
          hasBody: 'body' in item,
          body,
          comments:
            'comments' in item && typeof item.comments === 'number'
              ? item.comments
              : undefined,
          createdAtIso:
            'created_at' in item && typeof item.created_at === 'string'
              ? item.created_at
              : new Date(0).toISOString(),
          labels:
            'labels' in item && Array.isArray(item.labels)
              ? item.labels.flatMap((label: unknown) =>
                  typeof label === 'object' &&
                  label !== null &&
                  'name' in label &&
                  typeof label.name === 'string'
                    ? [label.name]
                    : [],
                )
              : undefined,
        };
      });
    }
  }

  private async recentOpenIssueItems(
    searchScope: InboundTaskSearchScope,
  ): Promise<SearchItem[]> {
    const cacheKey = JSON.stringify([
      searchScope.taskRepository,
      searchScope.projectUrl,
    ]);
    const cached = this.recentOpenIssueItemsCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const listing = Promise.all([
      this.loadRecentOpenIssueItems(searchScope.taskRepository),
      this.loadBoardRecentOpenIssueItems(searchScope.projectUrl),
    ]).then(([repositoryItems, boardItems]) => [
      ...repositoryItems,
      ...boardItems,
    ]);
    this.recentOpenIssueItemsCache.set(cacheKey, listing);
    return listing;
  }

  private async loadBoardRecentOpenIssueItems(
    projectUrl: string,
  ): Promise<SearchItem[]> {
    const board = projectBoardOf(projectUrl);
    const since = new Date(
      this.clock().getTime() - RECENT_OPEN_ISSUE_WINDOW_MS,
    );
    const searchQuery = `is:issue is:open updated:>=${since.toISOString().slice(0, 10)}`;
    const items: SearchItem[] = [];
    let after: string | null = null;
    for (let page = 0; page < BOARD_RECENT_ITEMS_MAX_PAGES; page += 1) {
      const result = await this.commandRunner.runCommand('gh', [
        'api',
        'graphql',
        '-f',
        `query=${boardRecentItemsQueryOf(board.ownerField)}`,
        '-f',
        `owner=${board.owner}`,
        '-F',
        `number=${board.number}`,
        '-f',
        `searchQuery=${searchQuery}`,
        ...(after === null ? [] : ['-f', `after=${after}`]),
      ]);
      if (result.exitCode !== 0) {
        const message = failureMessageOf('gh api graphql', result);
        if (isSearchRateLimitStderr(result.stderr))
          throw new InboundSearchRateLimitError(
            message,
            rateLimitResetEpochSecondsOf(result.stderr) ??
              (await this.rateLimitResetEpochSeconds('core')),
          );
        throw new Error(message);
      }
      const itemsPage = boardItemsPageOf(result.stdout, board.ownerField);
      for (const issue of itemsPage.issues) {
        if (
          issue.state === 'OPEN' &&
          Date.parse(issue.updatedAt) >= since.getTime()
        )
          items.push({
            htmlUrl: issue.url,
            title: issue.title,
            state: 'open',
            hasBody: true,
            body: issue.body,
            createdAtIso: issue.createdAt,
          });
      }
      if (!itemsPage.hasNextPage) return items;
      after = itemsPage.endCursor;
    }
    throw new Error(
      `project board recent-item listing has more than ${BOARD_RECENT_ITEMS_MAX_PAGES} pages of items`,
    );
  }

  private async loadRecentOpenIssueItems(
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
      if (item.labels !== undefined) task.labels = item.labels;
      return [task];
    });
  }

  private async rateLimitResetEpochSeconds(
    resource: 'search' | 'core' | 'graphql',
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

  async inboundMessageRecordedOn(
    issueUrl: string,
    message: InboundMessage,
  ): Promise<boolean> {
    const header = inboundTaskCommentHeaderOf(message);
    const body = await this.issueBodyOf(issueUrl);
    if (body !== null && body.includes(header)) return true;
    const comments = await this.issueCommentsOf(issueUrl);
    return comments.some((comment) => comment.body.includes(header));
  }

  async issueCreatedFromInboundMessage(
    issueUrl: string,
    message: InboundMessage,
  ): Promise<boolean> {
    const body = await this.issueBodyOf(issueUrl);
    return body !== null && isInboundNewTaskBodyOf(body, message);
  }

  async findTaskCreatedFromInboundMessage(input: {
    taskRepository: string;
    message: InboundMessage;
  }): Promise<CandidateTask | null> {
    const result = await this.commandRunner.runCommand('gh', [
      'api',
      '--paginate',
      `repos/${input.taskRepository}/issues?state=all&since=${encodeURIComponent(input.message.sentAtIso)}&per_page=100`,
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
    const header = inboundTaskCommentHeaderOf(input.message);
    const title = inboundNewTaskTitleOf(input.message);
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
        typeof item.title !== 'string' ||
        !('body' in item) ||
        (typeof item.body !== 'string' && item.body !== null)
      )
        throw new Error('gh issue lookup item has an unexpected shape');
      if ('pull_request' in item) continue;
      if (item.title !== title) continue;
      if (typeof item.body !== 'string' || !item.body.includes(header))
        continue;
      return { issueUrl: item.html_url, title: item.title, body: item.body };
    }
    return null;
  }

  async commentOnTask(issueUrl: string, body: string): Promise<void> {
    let repository: string;
    let number: string;
    try {
      ({ repository, number } = issueRepositoryAndNumberOf(issueUrl));
    } catch (error) {
      throw new Error(`${String(error)}: ${issueUrl}`, { cause: error });
    }
    for (const bodyPart of inboundTaskBodyPartsOf(body)) {
      const bodyFilePath = temporaryBodyFileOf(bodyPart);
      try {
        const result = await this.commandRunner.runCommand('gh', [
          'api',
          '-X',
          'POST',
          `repos/${repository}/issues/${number}/comments`,
          '-F',
          `body=@${bodyFilePath}`,
        ]);
        if (result.exitCode !== 0) {
          if (isSearchRateLimitStderr(result.stderr))
            throw await this.rateLimitErrorOf('gh comment', result, 'core');
          throw new Error(failureMessageOf('gh comment', result));
        }
      } finally {
        removeTemporaryBodyFile(bodyFilePath);
      }
    }
  }

  async createTask(input: {
    taskRepository: string;
    title: string;
    body: string;
    labelNames: string[];
  }): Promise<CandidateTask> {
    const labelArgs = input.labelNames.flatMap((label) => [
      '-f',
      `labels[]=${label}`,
    ]);
    const issueBodyParts = inboundTaskBodyPartsOf(input.body);
    const bodyFilePath = temporaryBodyFileOf(issueBodyParts[0]);
    let result: Awaited<ReturnType<LocalCommandRunner['runCommand']>>;
    try {
      result = await this.commandRunner.runCommand('gh', [
        'api',
        '-X',
        'POST',
        `repos/${input.taskRepository}/issues`,
        '-f',
        `title=${input.title}`,
        '-F',
        `body=@${bodyFilePath}`,
        '-f',
        `assignees[]=${this.assigneeLogin}`,
        ...labelArgs,
      ]);
    } finally {
      removeTemporaryBodyFile(bodyFilePath);
    }
    if (result.exitCode !== 0) {
      if (isSearchRateLimitStderr(result.stderr))
        throw await this.rateLimitErrorOf('gh issue create', result, 'core');
      throw new Error(failureMessageOf('gh issue create', result));
    }
    const responseContent = result.stdout.trim();
    let response: unknown;
    try {
      response = JSON.parse(responseContent);
    } catch (error) {
      throw new Error(
        `gh issue create returned an unexpected response: ${responseContent}`,
        { cause: error },
      );
    }
    const issueUrl =
      typeof response === 'object' &&
      response !== null &&
      'html_url' in response &&
      typeof response.html_url === 'string'
        ? response.html_url
        : null;
    if (issueUrl === null) {
      throw new Error(
        `gh issue create returned an unexpected response: ${responseContent}`,
      );
    }
    try {
      issueRepositoryAndNumberOf(issueUrl);
    } catch (error) {
      throw new Error(
        `gh issue create returned an unexpected response: ${responseContent}; ${String(error)}`,
        { cause: error },
      );
    }
    for (const bodyPart of issueBodyParts.slice(1))
      await this.commentOnTask(issueUrl, bodyPart);
    this.recentOpenIssueItemsCache.clear();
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
  labels?: string[];
  comments?: number;
};
