import type { ProjectItemFieldChange } from '../../../../../domain/PendingOperation';
import type { Clock } from '../../../../../usecase/adapter-interface/clock';
import type { LocalStoreRepositories } from '../../../../../usecase/adapter-interface/localStoreRepositories';
import { pendingOperationCreate } from '../../../../../usecase/pendingOperationCreate';
import { storyTabScreenLoad } from './storyTabScreenLoad';

export type StoryTabTaskChange =
  | Exclude<ProjectItemFieldChange, { field: 'isClosed' } | { field: 'none' }>
  | { field: 'dependedIssueUrls'; dependedIssueUrls: readonly string[] };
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
    const kind =
      change.field === 'status'
        ? 'SetStatus'
        : change.field === 'storyOptionId'
          ? 'SetStory'
          : change.field === 'agent'
            ? 'SetAgent'
            : change.field === 'dependedIssueUrls'
              ? 'SetDependedIssueUrl'
              : 'SetNextActionDate';
    const operationChange =
      change.field === 'dependedIssueUrls'
        ? {
            field: change.field,
            dependedIssueUrls: [...change.dependedIssueUrls],
          }
        : change;
    const created = await pendingOperationCreate({ localStore, clock })({
      pjcode,
      screenUrl,
      draft: {
        operationId: createOperationId(),
        projectItemId,
        kind,
        change: operationChange,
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
    return storyTabScreenLoad({ localStore, clock, pjcode, screenUrl });
  };
