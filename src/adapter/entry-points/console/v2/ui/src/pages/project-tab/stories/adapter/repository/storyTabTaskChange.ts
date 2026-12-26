import type { ProjectItemFieldChange } from '../../../../../domain/PendingOperation';
import type { Clock } from '../../../../../usecase/adapter-interface/clock';
import type { LocalStoreRepositories } from '../../../../../usecase/adapter-interface/localStoreRepositories';
import {
  type PendingOperationDraft,
  pendingOperationCreate,
} from '../../../../../usecase/pendingOperationCreate';
import { storyTabScreenLoad } from './storyTabScreenLoad';

export type StoryTabTaskChange =
  | Exclude<ProjectItemFieldChange, { field: 'isClosed' } | { field: 'none' }>
  | { field: 'dependedIssueUrls'; dependedIssueUrls: readonly string[] };
type StoryTabTaskOperation = PendingOperationDraft extends infer Draft
  ? Draft extends { operationId: string; projectItemId: string }
    ? Omit<Draft, 'operationId' | 'projectItemId'>
    : never
  : never;
export const storyTabTaskChange =
  ({
    localStore,
    clock,
    createOperationId,
  }: {
    localStore: LocalStoreRepositories;
    clock: Clock;
    createOperationId: () => string;
  }) =>
  async ({
    pjcode,
    screenUrl,
    projectItemId,
    change,
  }: {
    pjcode: string;
    screenUrl: string;
    projectItemId: string;
    change: StoryTabTaskChange;
  }) => {
    if (change.field === 'agent') {
      if (change.agent === null)
        return storyTabScreenLoad({ localStore, clock, pjcode, screenUrl });
      const created = await pendingOperationCreate({ localStore, clock })({
        pjcode,
        screenUrl,
        draft: {
          operationId: createOperationId(),
          projectItemId,
          kind: 'Agent',
          value: { agentOptionId: change.agent },
        },
      });
      if (created.kind !== 'created')
        return {
          kind: 'failed' as const,
          message:
            created.kind === 'projectNotCached'
              ? `Project ${created.pjcode} is not cached locally`
              : 'Could not create pending operation',
        };
      return {
        kind: 'loaded' as const,
        project: created.screen.project,
        stories: created.screen.stories,
        items: created.screen.items,
      };
    }
    const operation: StoryTabTaskOperation =
      change.field === 'status'
        ? {
            kind: 'Status' as const,
            value: { statusName: change.status, commentBody: null },
          }
        : change.field === 'storyOptionId'
          ? {
              kind: 'Story' as const,
              value: { storyOptionId: change.storyOptionId },
            }
          : change.field === 'nextActionDate'
            ? {
                kind: 'NextActionDate' as const,
                value: {
                  nextActionDate:
                    change.nextActionDate?.toISOString().slice(0, 10) ?? null,
                },
              }
            : change.field === 'nextActionHour'
              ? {
                  kind: 'NextActionHour' as const,
                  value: { nextActionHour: change.nextActionHour },
                }
              : {
                  kind: 'DependedIssue' as const,
                  value: {
                    dependedIssueUrls: [...change.dependedIssueUrls],
                    replaceExisting: true,
                  },
                };
    const created = await pendingOperationCreate({ localStore, clock })({
      pjcode,
      screenUrl,
      draft: {
        operationId: createOperationId(),
        projectItemId,
        ...operation,
      },
    });
    if (created.kind !== 'created')
      return {
        kind: 'failed' as const,
        message:
          created.kind === 'projectNotCached'
            ? `Project ${created.pjcode} is not cached locally`
            : 'Could not create pending operation',
      };
    return {
      kind: 'loaded' as const,
      project: created.screen.project,
      stories: created.screen.stories,
      items: created.screen.items,
    };
  };
