import {
  discardHeldAttachments,
  type HeldAttachmentStore,
  heldAttachmentIdsIn,
  heldAttachmentIdsInRequestBody,
} from './heldAttachments';

export type HeldAttachmentReferences = {
  queuedRequestBodies: ReadonlyArray<Record<string, unknown>>;
  draftBodies: ReadonlyArray<string>;
};

export const discardUnreferencedHeldAttachments = (options: {
  heldIds: ReadonlyArray<string>;
  store: HeldAttachmentStore;
  loadReferences: () => HeldAttachmentReferences;
}): Promise<void> => {
  const references = options.loadReferences();
  const referencedHeldIds = new Set([
    ...references.queuedRequestBodies.flatMap(heldAttachmentIdsInRequestBody),
    ...references.draftBodies.flatMap(heldAttachmentIdsIn),
  ]);
  return discardHeldAttachments(
    options.heldIds.filter((heldId) => !referencedHeldIds.has(heldId)),
    options.store,
  );
};
