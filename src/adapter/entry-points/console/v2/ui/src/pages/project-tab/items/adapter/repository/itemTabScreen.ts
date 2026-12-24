import type { ProjectItemKind } from '../../../../../domain/ProjectItem';
import type { Clock } from '../../../../../usecase/adapter-interface/clock';
import type { LocalStoreRepositories } from '../../../../../usecase/adapter-interface/localStoreRepositories';
import type { PendingOperationDraft } from '../../../../../usecase/pendingOperationCreate';
import { pendingOperationCreate } from '../../../../../usecase/pendingOperationCreate';
import { pendingOperationDelete } from '../../../../../usecase/pendingOperationDelete';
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
    const draft: PendingOperationDraft = {
      operationId: input.operationId ?? randomUUID(),
      kind: 'OkAndAwaitingWorkspace',
      projectItemId: input.projectItemId,
      change: {
        field: 'status',
        status: input.awaitingWorkspaceStatus ?? 'Awaiting Workspace',
      },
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
    const operation = await localStore.pendingOperationRepository.find(
      input.pjcode,
      input.operationId,
    );
    if (operation?.state === 'Queued')
      await localStore.pendingOperationRepository.delete(
        input.pjcode,
        input.operationId,
      );
    else {
      const result = await pendingOperationDelete({ localStore })({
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
    }
    const loaded = await screenDataReadLatest({ localStore, clock })({
      pjcode: input.pjcode,
      screenUrl: input.screenUrl,
    });
    return loaded.kind === 'read'
      ? { kind: 'reloaded' as const, screen: loaded.screen }
      : loaded;
  };
