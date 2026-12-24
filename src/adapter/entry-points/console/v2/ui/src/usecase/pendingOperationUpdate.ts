import type { PendingOperationState } from '../domain/PendingOperation';
import { transitionPendingOperation } from '../domain/PendingOperationTransition';
import {
  advanceScreenSnapshot,
  pinScreenSnapshot,
} from '../domain/ScreenSnapshot';
import type { Clock } from './adapter-interface/clock';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import { type ScreenData, screenDataBuild } from './screenData';
import { screenItemDetailLoad } from './screenItemDetailLoad';
export type PendingOperationUpdateDependencies = {
  localStore: LocalStoreRepositories;
  clock: Clock;
};
export type PendingOperationUpdateResult =
  | { kind: 'resent'; screen: ScreenData }
  | { kind: 'notFound'; operationId: string }
  | { kind: 'refused'; from: PendingOperationState };
export const pendingOperationUpdate =
  ({ localStore, clock }: PendingOperationUpdateDependencies) =>
  async ({
    pjcode,
    operationId,
    screenUrl,
  }: {
    pjcode: string;
    operationId: string;
    screenUrl?: string;
  }): Promise<PendingOperationUpdateResult> => {
    const operation = await localStore.pendingOperationRepository.find(
      pjcode,
      operationId,
    );
    if (!operation) return { kind: 'notFound', operationId };
    const transition = transitionPendingOperation(operation, {
      type: 'Resend',
    });
    if (transition.outcome === 'Refused')
      return { kind: 'refused', from: transition.from };
    if (transition.outcome === 'Removed')
      throw new Error('Pending operation transition invariant violated');
    await localStore.pendingOperationRepository.save(
      pjcode,
      transition.operation,
    );
    if (!screenUrl) throw new Error('Screen URL is required');
    const storedScreen =
      await localStore.screenSnapshotRepository.load(screenUrl);
    const now = clock.now();
    const latestRevision = Math.max(
      (await localStore.syncCursorRepository.load(pjcode))?.revision ?? 0,
      storedScreen?.snapshot.revision ?? 0,
    );
    const project =
      (await localStore.projectRepository.load(pjcode)) ??
      storedScreen?.project;
    if (!project) throw new Error(`Project ${pjcode} is not cached`);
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
    const itemDetail = storedScreen?.itemDetail
      ? await screenItemDetailLoad(localStore)(
          storedScreen.itemDetail.projectItemId,
        )
      : undefined;
    const screen = screenDataBuild(
      snapshot,
      project,
      stories,
      items,
      pendingOperations,
      itemDetail,
    );
    await localStore.screenSnapshotRepository.save(screen);
    return { kind: 'resent', screen };
  };
