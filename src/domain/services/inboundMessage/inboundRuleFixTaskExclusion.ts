import type { CandidateTask } from '../../entities/inboundMessage/InboundMessage';
import type { InboundTaskRepository } from '../../usecases/adapter-interfaces/InboundTaskRepository';
import { isInboundRuleFixTaskTitle } from './inboundOpusCheck';

const CANDIDATE_SEARCH_METHOD_NAMES: ReadonlySet<string | symbol> = new Set([
  'searchOpenTasksMentioning',
  'searchOpenTasksMentioningAny',
  'searchOpenTasksRecordingConversation',
  'searchOpenTasksRecordingSender',
  'searchOpenTasksMentioningSentMessages',
  'searchOpenTasksMentioningConversationAfterSentMessages',
  'searchOpenTasksCreatedFromInboundSince',
]);

type RepositoryMethod = (...args: unknown[]) => unknown;
type TaskSearchMethod = (...args: unknown[]) => Promise<CandidateTask[]>;

const isRepositoryMethod = (value: unknown): value is RepositoryMethod =>
  typeof value === 'function';
const isTaskSearchMethod = (value: unknown): value is TaskSearchMethod =>
  typeof value === 'function';

const withoutRuleFixTasks = (tasks: CandidateTask[]): CandidateTask[] =>
  tasks.filter((task) => !isInboundRuleFixTaskTitle(task.title));

export const excludingRuleFixTasks = (
  repository: InboundTaskRepository,
): InboundTaskRepository =>
  new Proxy(repository, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (!isRepositoryMethod(value)) return value;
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
