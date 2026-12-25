import type { Clock } from '../../../../../usecase/adapter-interface/clock';
import type { LocalStoreRepositories } from '../../../../../usecase/adapter-interface/localStoreRepositories';
import type { PendingOperationDraft } from '../../../../../usecase/pendingOperationCreate';
import { pendingOperationCreate } from '../../../../../usecase/pendingOperationCreate';

export const storyTabStoryOperation =
  ({
    localStore,
    clock,
  }: {
    localStore: LocalStoreRepositories;
    clock: Clock;
  }) =>
  async ({
    pjcode,
    screenUrl,
    draft,
  }: {
    pjcode: string;
    screenUrl: string;
    draft: PendingOperationDraft;
  }) =>
    pendingOperationCreate({ localStore, clock })({
      pjcode,
      screenUrl,
      draft,
    });
