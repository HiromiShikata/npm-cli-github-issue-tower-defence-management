import type { PendingOperationValue } from '../domain/PendingOperation';
import {
  advanceScreenSnapshot,
  pinScreenSnapshot,
} from '../domain/ScreenSnapshot';
import type { Clock } from './adapter-interface/clock';
import type { PendingOperationValueOperation } from './adapter-interface/localPendingOperationRepository';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import { type ScreenData, screenDataBuild } from './screenData';
import { screenItemDetailLoad } from './screenItemDetailLoad';

export type PendingOperationDraft = {
  [Kind in PendingOperationValue['kind']]: Omit<
    Extract<PendingOperationValueOperation, { kind: Kind }>,
    'state' | 'attemptCount' | 'rejectionReason' | 'createdAt'
  >;
}[PendingOperationValue['kind']];
export type PendingOperationCreateDependencies = {
  localStore: LocalStoreRepositories;
  clock: Clock;
};
export type PendingOperationCreateResult =
  | { kind: 'created'; screen: ScreenData }
  | { kind: 'duplicateOperationId'; operationId: string }
  | { kind: 'projectNotCached'; pjcode: string };

export const pendingOperationCreate =
  ({ localStore, clock }: PendingOperationCreateDependencies) =>
  async ({
    pjcode,
    screenUrl,
    itemDetailProjectItemId,
    draft,
    baseScreen,
  }: {
    pjcode: string;
    screenUrl: string;
    itemDetailProjectItemId?: string;
    draft: PendingOperationDraft;
    baseScreen?: ScreenData;
  }): Promise<PendingOperationCreateResult> => {
    const existing = await localStore.pendingOperationRepository.find(
      pjcode,
      draft.operationId,
    );
    if (existing) {
      return { kind: 'duplicateOperationId', operationId: draft.operationId };
    }
    const project =
      baseScreen?.project ?? (await localStore.projectRepository.load(pjcode));
    if (!project) return { kind: 'projectNotCached', pjcode };
    const operation: PendingOperationValueOperation = {
      ...draft,
      state: 'Queued',
      attemptCount: 0,
      rejectionReason: null,
      createdAt: clock.now(),
    };
    await localStore.pendingOperationRepository.save(pjcode, operation);
    const now = clock.now();
    const latestRevision =
      baseScreen?.snapshot.revision ??
      (await localStore.syncCursorRepository.load(pjcode))?.revision ??
      0;
    const storedScreen =
      baseScreen === undefined
        ? await localStore.screenSnapshotRepository.load(screenUrl)
        : null;
    const baseSnapshot =
      storedScreen?.snapshot ??
      pinScreenSnapshot(screenUrl, latestRevision, now);
    const snapshot = advanceScreenSnapshot(
      baseSnapshot,
      'Submit',
      latestRevision,
      now,
    );
    const stories = baseScreen
      ? baseScreen.stories
      : await localStore.storyRepository.listByProject(pjcode);
    const items = baseScreen
      ? baseScreen.items
      : await localStore.projectItemRepository.listByProject(pjcode);
    const pendingOperations =
      await localStore.pendingOperationRepository.listByProject(pjcode);
    const itemDetail =
      baseScreen?.itemDetail ??
      (itemDetailProjectItemId
        ? await screenItemDetailLoad(localStore)(itemDetailProjectItemId)
        : undefined);
    const screen = screenDataBuild(
      snapshot,
      project,
      stories,
      items,
      pendingOperations,
      itemDetail,
    );
    await localStore.screenSnapshotRepository.save(screen);
    return { kind: 'created', screen };
  };
