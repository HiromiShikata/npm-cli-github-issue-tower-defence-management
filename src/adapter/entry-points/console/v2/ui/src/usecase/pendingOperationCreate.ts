import type { PendingOperationValue } from '../domain/PendingOperation';
import type { Project } from '../domain/Project';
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
    'state' | 'attemptCount' | 'rejectionReason' | 'rejectedAt' | 'createdAt'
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

export const pendingOperationScreenRedraw =
  ({ localStore, clock }: PendingOperationCreateDependencies) =>
  async ({
    pjcode,
    screenUrl,
    project,
    itemDetailProjectItemId,
  }: {
    pjcode: string;
    screenUrl: string;
    project: Project;
    itemDetailProjectItemId?: string;
  }): Promise<ScreenData> => {
    const now = clock.now();
    const latestRevision =
      (await localStore.syncCursorRepository.load(pjcode))?.revision ?? 0;
    const storedScreen =
      await localStore.screenSnapshotRepository.load(screenUrl);
    const baseSnapshot =
      storedScreen?.snapshot ??
      pinScreenSnapshot(screenUrl, latestRevision, now);
    const snapshot = advanceScreenSnapshot(
      baseSnapshot,
      'Submit',
      latestRevision,
      now,
    );
    const stories = await localStore.storyRepository.listByProject(pjcode);
    const items = await localStore.projectItemRepository.listByProject(pjcode);
    const pendingOperations =
      await localStore.pendingOperationRepository.listByProject(pjcode);
    const itemDetail = itemDetailProjectItemId
      ? await screenItemDetailLoad(localStore)(itemDetailProjectItemId)
      : undefined;
    const screen = screenDataBuild(
      snapshot,
      project,
      stories,
      items,
      pendingOperations,
      itemDetail,
      project.defaultNameWithOwner,
    );
    await localStore.screenSnapshotRepository.save(screen);
    return screen;
  };

export const pendingOperationCreate =
  ({ localStore, clock }: PendingOperationCreateDependencies) =>
  async ({
    pjcode,
    screenUrl,
    itemDetailProjectItemId,
    draft,
  }: {
    pjcode: string;
    screenUrl: string;
    itemDetailProjectItemId?: string;
    draft: PendingOperationDraft;
  }): Promise<PendingOperationCreateResult> => {
    const existing = await localStore.pendingOperationRepository.find(
      pjcode,
      draft.operationId,
    );
    if (existing) {
      return { kind: 'duplicateOperationId', operationId: draft.operationId };
    }
    const project = await localStore.projectRepository.load(pjcode);
    if (!project) return { kind: 'projectNotCached', pjcode };
    const operation: PendingOperationValueOperation = {
      ...draft,
      state: 'Queued',
      attemptCount: 0,
      rejectionReason: null,
      rejectedAt: null,
      createdAt: clock.now(),
    };
    await localStore.pendingOperationRepository.save(pjcode, operation);
    const screen = await pendingOperationScreenRedraw({ localStore, clock })({
      pjcode,
      screenUrl,
      project,
      itemDetailProjectItemId,
    });
    return { kind: 'created', screen };
  };
