import { findAwaitingWorkspaceStatusOption } from '../../../../../domain/Project';
import type { ProjectItemKind } from '../../../../../domain/ProjectItem';
import { buildProjectItemActionChanges } from '../../../../../domain/ProjectItemAction';
import type { Clock } from '../../../../../usecase/adapter-interface/clock';
import type { LocalStoreRepositories } from '../../../../../usecase/adapter-interface/localStoreRepositories';
import type { PendingOperationDraft } from '../../../../../usecase/pendingOperationCreate';
import { pendingOperationCreate } from '../../../../../usecase/pendingOperationCreate';
import { pendingOperationWithdraw } from '../../../../../usecase/pendingOperationWithdraw';
import { screenDataReadLatest } from '../../../../../usecase/screenDataReadLatest';
import type { ItemTabName } from '../../domain/itemTabList';
export type ItemTabScreenDependencies = {
  localStore: LocalStoreRepositories;
  clock: Clock;
  readLatest: ReturnType<typeof screenDataReadLatest>;
};
type Input = {
  pjcode: string;
  screenUrl: string;
  tabName: ItemTabName;
  agentFilter: string | null;
};
export const itemTabScreenLoad =
  ({ readLatest }: ItemTabScreenDependencies) =>
  async (input: Input) =>
    readLatest({ pjcode: input.pjcode, screenUrl: input.screenUrl });
export const itemTabScreenOk =
  ({
    localStore,
    clock,
    randomUUID = crypto.randomUUID.bind(crypto),
  }: {
    localStore: LocalStoreRepositories;
    clock: Clock;
    randomUUID?: () => string;
  }) =>
  async (
    input: Input & {
      projectItemId: string;
      projectItemKind: ProjectItemKind;
      repositoryNameWithOwner: string | null;
      number: number;
      operationId?: string;
      awaitingWorkspaceStatus?: string;
    },
  ) => {
    const project = await localStore.projectRepository.load(input.pjcode);
    const awaitingWorkspaceStatus = findAwaitingWorkspaceStatusOption(
      project?.statusOptions ?? null,
    );
    if (!awaitingWorkspaceStatus) {
      throw new Error('Awaiting Workspace status option not found');
    }
    const projectItem = (
      await localStore.projectItemRepository.listByProject(input.pjcode)
    ).find((item) => item.projectItemId === input.projectItemId);
    if (!projectItem) {
      throw new Error(`Project item not found: ${input.projectItemId}`);
    }
    const [change] = buildProjectItemActionChanges(
      {
        type: 'OkAndAwaitingWorkspace',
        statusName: awaitingWorkspaceStatus.name,
      },
      projectItem,
      clock.now(),
    );
    if (change.kind !== 'Status' || !('value' in change)) {
      throw new Error('OkAndAwaitingWorkspace must produce a value change');
    }
    const draft: PendingOperationDraft = {
      operationId: input.operationId ?? randomUUID(),
      kind: change.kind,
      projectItemId: input.projectItemId,
      value: change.value,
    };
    return pendingOperationCreate({ localStore, clock })({
      pjcode: input.pjcode,
      screenUrl: input.screenUrl,
      draft,
    });
  };
export const itemTabScreenUndo =
  ({
    localStore,
    clock,
  }: {
    localStore: LocalStoreRepositories;
    clock: Clock;
  }) =>
  async (input: Input & { operationId: string }) => {
    const result = await pendingOperationWithdraw({ localStore })({
      pjcode: input.pjcode,
      operationId: input.operationId,
    });
    if (result.kind === 'refused') {
      const loaded = await screenDataReadLatest({ localStore, clock })({
        pjcode: input.pjcode,
        screenUrl: input.screenUrl,
      });
      return loaded.kind === 'read'
        ? { ...result, screen: loaded.screen }
        : result;
    }
    const loaded = await screenDataReadLatest({ localStore, clock })({
      pjcode: input.pjcode,
      screenUrl: input.screenUrl,
    });
    return loaded.kind === 'read'
      ? { kind: 'reloaded' as const, screen: loaded.screen }
      : loaded;
  };
