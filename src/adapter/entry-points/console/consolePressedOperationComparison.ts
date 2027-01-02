import type { FieldOption, Project } from '../../../domain/entities/Project';
import type { Issue } from '../../../domain/entities/Issue';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { buildStoryObjectMap } from '../../../domain/entities/StoryObjectMap';
import type { ConsoleCompletedWrite } from '../../repositories/issue/consoleOperationWriteJournal';
import {
  sameFieldValue,
  type FieldValue,
} from './consoleRateLimitWriteRouting';

export type ConsoleComparedOperation = {
  requestPath: string;
  body: Record<string, unknown>;
  acceptedAt: string;
  pressedAt?: string;
  completedWrites: ConsoleCompletedWrite[];
  attemptedWrites?: { method: string; argsJson: string }[];
  seen?: Record<string, unknown>;
};

export type ConsolePressedOperationComparisonSources = {
  resolveIssueRepository: (
    url: string,
  ) => Pick<
    IssueRepository,
    | 'get'
    | 'getIssueByUrl'
    | 'getIssueOrPullRequestComments'
    | 'readCachedIssues'
    | 'createCommentByUrl'
  >;
  resolveProject: (pjcode: string) => Promise<{ project: Project } | null>;
  readLiveProject: (project: Project) => Promise<Project | null>;
  readMaxPreparingIssuesCount: (project: Project) => Promise<number | null>;
  log: (line: string) => void;
};

export type ConsolePressedOperationComparison = {
  captureSeen: (
    requestPath: string,
    body: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  shouldSend: (operation: ConsoleComparedOperation) => Promise<boolean>;
  recordFailedCheck?: (
    operation: ConsoleComparedOperation,
    error: unknown,
  ) => Promise<boolean>;
  rebaseSeen?: (
    sent: ConsoleComparedOperation,
    later: ConsoleComparedOperation,
  ) => Promise<
    { body: Record<string, unknown>; seen: Record<string, unknown> } | undefined
  >;
};

export class ConsoleReplayRecordCommentError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

export class ConsoleReplayContinueAfterFailedCheckError extends Error {
  constructor(message: string) {
    super(message);
  }
}

type ItemReader = {
  issue: (url: string) => Promise<Issue | null>;
  boardIssue: (url: string) => Promise<Issue | null>;
  commentBody: (url: string, commentId: string) => Promise<string | undefined>;
  commentIds: (url: string) => Promise<number[] | undefined>;
  stories: () => Promise<FieldOption[] | undefined>;
  maximumPreparingIssuesCount: () => Promise<number | null | undefined>;
};

type ComparedItem = {
  name: string;
  url: string | null;
  writeMethods: readonly string[];
  read: (reader: ItemReader) => Promise<FieldValue | undefined>;
  saved?: (body: Record<string, unknown>) => FieldValue | undefined;
};

const UNCOMPARED_PATHS: ReadonlySet<string> = new Set([
  '/api/comment',
  '/api/reviewcomment',
  '/api/createissue',
  '/api/createworkflowissue',
]);

const bodySeenKeys: Readonly<Record<string, string>> = {
  status: 'expectedStatusName',
  title: 'seenTitle',
  body: 'seenBody',
  commentBody: 'seenCommentBody',
  commentIds: 'seenCommentIds',
  maximumPreparingIssuesCount: 'seenMaximumPreparingIssuesCount',
};

const isFieldValue = (value: unknown): value is FieldValue =>
  value === null ||
  typeof value === 'string' ||
  typeof value === 'number' ||
  typeof value === 'boolean' ||
  (Array.isArray(value) &&
    value.every(
      (entry) => typeof entry === 'string' || typeof entry === 'number',
    ));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isPermanentMissingReadError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  return /(?:\bHTTP\s+|\bstatus code\s+)(?:404|410)\b/i.test(message);
};

const completedWriteMatchesItem = (
  item: ComparedItem,
  completedWrites: readonly { method: string; argsJson: string }[],
): boolean =>
  completedWrites.some((write) => {
    if (!item.writeMethods.includes(write.method)) return false;
    if (item.url === null) return true;
    try {
      const args: unknown = JSON.parse(write.argsJson);
      return (
        Array.isArray(args) &&
        ((args.length === 0 && item.name === 'status') ||
          args.some(
            (argument) =>
              argument === item.url ||
              (isRecord(argument) && argument.url === item.url),
          ))
      );
    } catch {
      return false;
    }
  });

const textOf = (value: unknown): string =>
  typeof value === 'string' ? value : '';

const dayOf = (value: Date | string | null): string | null =>
  value === null ? null : new Date(value).toISOString().slice(0, 10);

const orderOf = (stories: readonly { id: string }[]): string =>
  stories.map((story) => story.id).join(',');

const issueItem = (
  name: string,
  url: string,
  writeMethods: readonly string[],
  pick: (issue: Issue) => FieldValue,
  from: 'issue' | 'boardIssue' = 'boardIssue',
): ComparedItem => ({
  name,
  url,
  writeMethods,
  read: async (reader) => {
    const issue = await reader[from](url);
    return issue ? pick(issue) : undefined;
  },
});

const storyItem = (
  name: string,
  writeMethods: readonly string[],
  pick: (stories: FieldOption[]) => FieldValue,
): ComparedItem => ({
  name,
  url: null,
  writeMethods,
  read: async (reader) => {
    const stories = await reader.stories();
    return stories === undefined ? undefined : pick(stories);
  },
});

const statusItem = (url: string): ComparedItem =>
  issueItem('status', url, ['updateStatus'], (issue) => issue.status);

const closedStateItem = (url: string): ComparedItem =>
  issueItem(
    'state',
    url,
    ['closeIssueByUrl', 'closePullRequest'],
    (issue) => issue.state,
    'issue',
  );

const dependedItem = (url: string): ComparedItem =>
  issueItem(
    'dependedIssueUrls',
    url,
    ['setDependedIssueUrl', 'replaceDependedIssueUrlField'],
    (issue) => issue.dependedIssueUrls,
  );

const triageItems = (
  body: Record<string, unknown>,
  url: string,
): ComparedItem[] => {
  const action = textOf(body.action);
  const nextActionDate = (): ComparedItem =>
    issueItem(
      'nextActionDate',
      url,
      ['updateNextActionDate', 'clearProjectField'],
      (issue) => dayOf(issue.nextActionDate),
    );
  const nextActionHour = (): ComparedItem =>
    issueItem(
      'nextActionHour',
      url,
      ['updateNextActionHour', 'clearProjectField'],
      (issue) => issue.nextActionHour,
    );
  if (action === 'close' || action === 'close_not_planned') {
    return [closedStateItem(url)];
  }
  if (action === 'set_status') {
    return [statusItem(url)];
  }
  if (action === 'set_story') {
    return [issueItem('story', url, ['updateStory'], (issue) => issue.story)];
  }
  if (action === 'set_agent') {
    return [
      issueItem(
        'agentOptionId',
        url,
        ['setIssueAgentField'],
        (issue) => issue.agentOptionId ?? null,
      ),
    ];
  }
  if (action === 'set_next_action_date') {
    return [nextActionDate()];
  }
  if (action === 'set_next_action_hour') {
    return [nextActionHour()];
  }
  if (action === 'set_depended_issue') {
    return [dependedItem(url)];
  }
  if (action.startsWith('snooze_')) {
    return [action.includes('hour') ? nextActionHour() : nextActionDate()];
  }
  return [];
};

const reviewItems = (body: Record<string, unknown>): ComparedItem[] => {
  const prUrl = textOf(body.prUrl);
  const statusUrl = textOf(body.issueUrl) || prUrl;
  const status = statusItem(statusUrl);
  if (body.action === 'unnecessary') return [status, closedStateItem(prUrl)];
  if (body.action === 'close') {
    return textOf(body.issueUrl) === ''
      ? [closedStateItem(prUrl)]
      : [status, closedStateItem(prUrl)];
  }
  return [status];
};

const comparedItems = (
  requestPath: string,
  body: Record<string, unknown>,
): ComparedItem[] => {
  const url = textOf(body.issueUrl);
  const optionId = body.storyOptionId;
  const optionItem = (
    property: 'name' | 'color' | 'description',
  ): ComparedItem =>
    storyItem(
      `story-${property}`,
      ['updateStoryList', 'updateStoryOptionColor'],
      (stories) =>
        stories.find((story) => story.id === optionId)?.[property] ?? null,
    );
  switch (requestPath) {
    case '/api/deleteallcomments':
      return [
        {
          name: 'commentIds',
          url,
          writeMethods: ['deleteAllCommentsByUrl'],
          read: (reader) => reader.commentIds(url),
          saved: (savedBody) => {
            const seenCommentIds = savedBody.seenCommentIds;
            return Array.isArray(seenCommentIds) &&
              seenCommentIds.every((id) => typeof id === 'number')
              ? seenCommentIds
              : undefined;
          },
        },
      ];
    case '/api/renameissue':
      return [
        issueItem(
          'title',
          url,
          ['updateIssueTitle'],
          (issue) => issue.title,
          'issue',
        ),
      ];
    case '/api/issuebody':
      return [
        issueItem(
          'body',
          url,
          ['updateIssueBody'],
          (issue) => issue.body ?? '',
          'issue',
        ),
      ];
    case '/api/issuecommentbody':
      return [
        {
          name: 'commentBody',
          url,
          writeMethods: ['updateIssueCommentBody'],
          read: (reader) => reader.commentBody(url, String(body.commentId)),
        },
      ];
    case '/api/triage':
      return triageItems(body, url);
    case '/api/review':
      return reviewItems(body);
    case '/api/intmux':
      return [statusItem(url)];
    case '/api/setdependedissueurl':
      return [dependedItem(url)];
    case '/api/reorderstory':
      return [storyItem('storyOrder', ['updateStoryList'], orderOf)];
    case '/api/sortstoriesbycolor':
      return [storyItem('storyOrder', ['updateStoryList'], orderOf)];
    case '/api/addstory':
      return [
        storyItem('storyNameExists', ['updateStoryList'], (stories) =>
          stories.some((story) => story.name === body.storyName),
        ),
      ];
    case '/api/deletestory':
      return [optionItem('name')];
    case '/api/renamestory':
      return [optionItem('name')];
    case '/api/storycolor':
      return [optionItem('color')];
    case '/api/storydescription':
      return [optionItem('description')];
    case '/api/projectsettings':
      return [
        {
          name: 'maximumPreparingIssuesCount',
          url: null,
          writeMethods: [],
          read: (reader) => reader.maximumPreparingIssuesCount(),
        },
      ];
    default:
      return [];
  }
};

const deleteStoryFollowUpItems = (
  body: Record<string, unknown>,
): ComparedItem[] => {
  const followUp = body.__deleteStoryFollowUp;
  if (!isRecord(followUp)) return [];
  const items: ComparedItem[] = [];
  const storyIssue = followUp.storyIssue;
  if (isRecord(storyIssue) && typeof storyIssue.url === 'string') {
    items.push({
      ...issueItem(
        'deleteStoryFollowUpState',
        storyIssue.url,
        ['closeIssueByUrl'],
        (issue) => issue.state,
        'issue',
      ),
      saved: () =>
        isFieldValue(storyIssue.state) ? storyIssue.state : undefined,
    });
  }
  const tasks = followUp.tasks;
  if (Array.isArray(tasks)) {
    for (const task of tasks) {
      if (!isRecord(task) || typeof task.url !== 'string') continue;
      items.push({
        ...issueItem(
          `deleteStoryFollowUpTask:${task.url}`,
          task.url,
          ['clearProjectField'],
          (issue) => issue.story,
        ),
        saved: () => (isFieldValue(task.story) ? task.story : undefined),
      });
    }
  }
  return items;
};

export const createConsolePressedOperationComparison = (
  sources: ConsolePressedOperationComparisonSources,
): ConsolePressedOperationComparison => {
  const projectOf = async (
    body: Record<string, unknown>,
  ): Promise<Project | null> =>
    typeof body.pjcode === 'string'
      ? ((await sources.resolveProject(body.pjcode))?.project ?? null)
      : null;

  const cachedIssuesOf = async (
    project: Project,
    url: string,
  ): Promise<Issue[]> =>
    (await sources.resolveIssueRepository(url).readCachedIssues(project.id))
      ?.issues ?? [];

  const cacheReader = (project: Project | null): ItemReader => {
    const issue = async (url: string): Promise<Issue | null> =>
      project === null
        ? null
        : ((await cachedIssuesOf(project, url)).find(
            (cached) => cached.url === url,
          ) ?? null);
    return {
      issue,
      boardIssue: issue,
      commentBody: async () => undefined,
      commentIds: async (url) =>
        (
          await sources
            .resolveIssueRepository(url)
            .getIssueOrPullRequestComments(url)
        )?.map((comment) => comment.id),
      stories: async () => project?.story?.stories,
      maximumPreparingIssuesCount: async () => undefined,
    };
  };

  const liveReader = (project: Project | null): ItemReader => {
    const issue = (url: string): Promise<Issue | null> =>
      sources
        .resolveIssueRepository(url)
        .getIssueByUrl(url, { bypassCache: true });
    return {
      issue,
      boardIssue: async (url) =>
        (project === null
          ? null
          : await sources.resolveIssueRepository(url).get(url, project)) ??
        issue(url),
      commentBody: async (url, commentId) =>
        (
          await sources
            .resolveIssueRepository(url)
            .getIssueOrPullRequestComments(url)
        ).find((comment) => String(comment.id) === commentId)?.body,
      commentIds: async (url) =>
        (
          await sources
            .resolveIssueRepository(url)
            .getIssueOrPullRequestComments(url)
        ).map((comment) => comment.id),
      stories: async () =>
        project === null
          ? undefined
          : (await sources.readLiveProject(project))?.story?.stories,
      maximumPreparingIssuesCount: async () =>
        project === null
          ? undefined
          : sources.readMaxPreparingIssuesCount(project),
    };
  };

  const storyRecordUrl = async (
    project: Project | null,
    storyOptionId: unknown,
  ): Promise<string | null> => {
    if (project === null) return null;
    const issues = await cachedIssuesOf(project, project.url);
    const storyObjectMap = buildStoryObjectMap({ project, issues });
    const storyIds = (project.story?.stories ?? []).map((story) => story.id);
    const mappedUrl = [textOf(storyOptionId), ...storyIds]
      .map((id) => storyObjectMap.get(id)?.storyIssue?.url)
      .find((url) => url !== undefined);
    if (mappedUrl !== undefined) return mappedUrl;
    const optionNames = [textOf(storyOptionId), ...storyIds]
      .map(
        (id) => project.story?.stories.find((story) => story.id === id)?.name,
      )
      .filter((name): name is string => name !== undefined);
    return (
      optionNames
        .map((name) => issues.find((issue) => issue.title === name)?.url)
        .find((url) => url !== undefined) ?? null
    );
  };

  const operationItems = (
    requestPath: string,
    body: Record<string, unknown>,
  ): ComparedItem[] =>
    body.__deleteStoryFollowUp !== undefined
      ? deleteStoryFollowUpItems(body)
      : [
          ...comparedItems(requestPath, body),
          ...deleteStoryFollowUpItems(body),
        ];

  return {
    captureSeen: async (requestPath, body) => {
      const seen: Record<string, unknown> = {};
      for (const item of operationItems(requestPath, body)) {
        const bodyKey = bodySeenKeys[item.name];
        if (bodyKey !== undefined && bodyKey in body) {
          seen[item.name] = body[bodyKey];
          continue;
        }
        try {
          seen[item.name] = await item.read(cacheReader(await projectOf(body)));
        } catch (error) {
          sources.log(
            `[console-pressed-operation-queue] no cached value route=${requestPath} field=${item.name}: ${String(error)}`,
          );
        }
      }
      return seen;
    },
    shouldSend: async (operation) => {
      const { requestPath, body } = operation;
      const completedWrites = [
        ...operation.completedWrites,
        ...(Array.isArray(body.__completedWrites)
          ? body.__completedWrites.filter(
              (write): write is ConsoleCompletedWrite =>
                isRecord(write) &&
                typeof write.method === 'string' &&
                typeof write.argsJson === 'string',
            )
          : []),
      ];
      if (UNCOMPARED_PATHS.has(requestPath)) return true;
      const items = operationItems(requestPath, body).filter(
        (item) => !completedWriteMatchesItem(item, completedWrites),
      );
      if (items.length === 0) return true;
      const project = await projectOf(body);
      const reader = liveReader(project);
      for (const item of items) {
        let live: FieldValue | undefined;
        try {
          live = await item.read(reader);
        } catch (error) {
          if (!isPermanentMissingReadError(error)) throw error;
          live = undefined;
        }
        const bodySeenKey = bodySeenKeys[item.name];
        const storedSeen =
          item.saved?.(body) ??
          (bodySeenKey === undefined ? undefined : body[bodySeenKey]) ??
          operation.seen?.[item.name];
        const seen = isFieldValue(storedSeen) ? storedSeen : undefined;
        if (
          requestPath === '/api/deleteallcomments' &&
          item.name === 'commentIds'
        ) {
          if (
            !Array.isArray(seen) ||
            !seen.every((id) => typeof id === 'number')
          ) {
            continue;
          }
          if (Array.isArray(live) && sameFieldValue(item.name, seen, live)) {
            continue;
          }
          const attempted = completedWriteMatchesItem(
            item,
            operation.attemptedWrites ?? [],
          );
          const remainingAfterAttempt =
            attempted &&
            Array.isArray(live) &&
            live.every(
              (commentId) =>
                typeof commentId === 'number' && seen.includes(commentId),
            );
          if (remainingAfterAttempt) continue;
        }
        if (
          seen === undefined ||
          (live !== undefined && sameFieldValue(item.name, seen, live))
        ) {
          continue;
        }
        const target =
          item.url ?? (await storyRecordUrl(project, body.storyOptionId));
        if (target === null) {
          throw new ConsoleReplayContinueAfterFailedCheckError(
            'changed-item comment target unavailable',
          );
        }
        const intended = Object.fromEntries(
          Object.entries(body).filter(
            ([key]) => key !== 'actionId' && !key.startsWith('seen'),
          ),
        );
        try {
          await sources
            .resolveIssueRepository(target)
            .createCommentByUrl(
              target,
              `The operation queued because of the GitHub rate limit was not sent because the item had changed. Route: ${requestPath}; changed field: ${item.name}; value seen: ${JSON.stringify(seen)}; live value: ${live === undefined ? 'not found' : JSON.stringify(live)}; intended request: ${JSON.stringify(intended)}; press time: ${operation.pressedAt ?? operation.acceptedAt}.`,
            );
        } catch (error) {
          throw new ConsoleReplayRecordCommentError(error);
        }
        return false;
      }
      return true;
    },
    recordFailedCheck: async (operation, error) => {
      const { requestPath, body } = operation;
      const items = operationItems(requestPath, body);
      const target =
        items.find((item) => item.url !== null)?.url ??
        (await storyRecordUrl(await projectOf(body), body.storyOptionId));
      if (target === null) {
        sources.log(
          `[console-pressed-operation-queue] changed-item comment target unavailable route=${requestPath}`,
        );
        return false;
      }
      const intended = Object.fromEntries(
        Object.entries(body).filter(
          ([key]) => key !== 'actionId' && !key.startsWith('seen'),
        ),
      );
      try {
        await sources
          .resolveIssueRepository(target)
          .createCommentByUrl(
            target,
            `The queued operation was not sent because it could not be checked. Route: ${requestPath}; intended request: ${JSON.stringify(intended)}; press time: ${operation.pressedAt ?? operation.acceptedAt}; last error: ${error instanceof Error ? error.message : String(error)}.`,
          );
        return true;
      } catch (recordError) {
        sources.log(
          `[console-pressed-operation-queue] failed to record comparison cap route=${requestPath}: ${recordError instanceof Error ? recordError.message : String(recordError)}`,
        );
        return false;
      }
    },
    rebaseSeen: async (sent, later) => {
      const sentItems = operationItems(sent.requestPath, sent.body);
      const laterItems = operationItems(later.requestPath, later.body);
      const project = await projectOf(later.body);
      const reader = liveReader(project);
      const body = { ...later.body };
      const seen = { ...(later.seen ?? {}) };
      let changed = false;
      for (const laterItem of laterItems) {
        const sentItem = sentItems.find(
          (candidate) =>
            candidate.name === laterItem.name &&
            candidate.url === laterItem.url,
        );
        if (sentItem === undefined) continue;
        const sentBodyKey = bodySeenKeys[sentItem.name];
        const laterBodyKey = bodySeenKeys[laterItem.name];
        const sentValue =
          sentItem.saved?.(sent.body) ??
          (sentBodyKey === undefined ? undefined : sent.body[sentBodyKey]) ??
          sent.seen?.[sentItem.name];
        const laterValue =
          laterItem.saved?.(later.body) ??
          (laterBodyKey === undefined ? undefined : later.body[laterBodyKey]) ??
          later.seen?.[laterItem.name];
        if (
          !isFieldValue(sentValue) ||
          !isFieldValue(laterValue) ||
          !sameFieldValue(laterItem.name, sentValue, laterValue)
        )
          continue;
        const live = await laterItem.read(reader);
        if (!isFieldValue(live)) continue;
        seen[laterItem.name] = live;
        if (laterBodyKey !== undefined) body[laterBodyKey] = live;
        changed = true;
      }
      return changed ? { body, seen } : undefined;
    },
  };
};
