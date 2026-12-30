import type {
  CandidateTask,
  RecentInboundTaskSearchResult,
} from '../../entities/inboundMessage/InboundMessage';
import type { InboundTaskRepository } from '../../usecases/adapter-interfaces/InboundTaskRepository';
import { isInboundRuleFixTaskTitle } from './inboundOpusCheck';
import { isInboundDigestIssueTitle } from './inboundDigestIssue';

const CANDIDATE_SEARCH_METHOD_NAMES: ReadonlySet<string | symbol> = new Set([
  'listOpenBoardTasks',
  'searchOpenTasksMentioning',
  'searchOpenTasksMentioningAny',
  'searchOpenTasksRecordingConversation',
  'searchOpenTasksRecordingSender',
  'searchOpenTasksMentioningSentMessages',
  'searchOpenTasksMentioningConversationAfterSentMessages',
]);
const RECENT_INBOUND_TASK_SEARCH_METHOD_NAME =
  'searchOpenTasksCreatedFromInboundSince';

type RepositoryMethod = (...args: unknown[]) => unknown;
type TaskSearchMethod = (...args: unknown[]) => Promise<CandidateTask[]>;
type RecentInboundTaskSearchMethod = (
  ...args: unknown[]
) => Promise<RecentInboundTaskSearchResult>;

const isRepositoryMethod = (value: unknown): value is RepositoryMethod =>
  typeof value === 'function';
const isTaskSearchMethod = (value: unknown): value is TaskSearchMethod =>
  typeof value === 'function';
const isRecentInboundTaskSearchMethod = (
  value: unknown,
): value is RecentInboundTaskSearchMethod => typeof value === 'function';

const withoutRuleFixTasks = (tasks: CandidateTask[]): CandidateTask[] =>
  tasks.filter(
    (task) =>
      !isInboundRuleFixTaskTitle(task.title) &&
      !isInboundDigestIssueTitle(task.title),
  );

const recentInboundTaskSearchResultWithoutRuleFixTasks = (
  result: RecentInboundTaskSearchResult,
): RecentInboundTaskSearchResult => ({
  tasks: withoutRuleFixTasks(result.tasks),
  commentLookupFailures: result.commentLookupFailures.filter(
    ({ task }) => !isInboundRuleFixTaskTitle(task.title),
  ),
});

export const excludingRuleFixTasks = (
  repository: InboundTaskRepository,
): InboundTaskRepository =>
  new Proxy(repository, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (!isRepositoryMethod(value)) return value;
      if (
        property === RECENT_INBOUND_TASK_SEARCH_METHOD_NAME &&
        isRecentInboundTaskSearchMethod(value)
      )
        return async (...args: unknown[]) =>
          recentInboundTaskSearchResultWithoutRuleFixTasks(
            await value.call(target, ...args),
          );
      if (
        typeof property !== 'string' ||
        !CANDIDATE_SEARCH_METHOD_NAMES.has(property)
      )
        return (...args: unknown[]) => value.call(target, ...args);
      if (!isTaskSearchMethod(value)) return value;
      return async (...args: unknown[]) =>
        withoutRuleFixTasks(await value.call(target, ...args));
    },
  });
