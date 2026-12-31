import { useCallback, useEffect, useState } from 'react';
import { pendingOperationDelete } from '../../usecase/pendingOperationDelete';
import { pendingOperationUpdate } from '../../usecase/pendingOperationUpdate';
import {
  type RejectedOperationListEntry,
  rejectedOperationListRead,
} from '../../usecase/rejectedOperationListRead';
import { dexieOpenLocalStore } from './dexieLocalStore';

export const useRejectedOperationList = (
  pjcode: string,
  screenUrl: string,
  open: boolean,
) => {
  const [entries, setEntries] = useState<RejectedOperationListEntry[]>([]);
  const [reloadToken, setReloadToken] = useState(0);
  const reload = useCallback(() => setReloadToken((token) => token + 1), []);

  useEffect(() => {
    void reloadToken;
    if (!open) return;
    let active = true;
    let store: Awaited<ReturnType<typeof dexieOpenLocalStore>> | undefined;
    void dexieOpenLocalStore()
      .then(async (openedStore) => {
        if (!active) {
          openedStore.close();
          return;
        }
        store = openedStore;
        setEntries(
          await rejectedOperationListRead({
            localStore: openedStore.repositories,
          })(pjcode),
        );
      })
      .catch((error: unknown) => console.error(error));
    return () => {
      active = false;
      store?.close();
    };
  }, [open, pjcode, reloadToken]);

  const resend = useCallback(
    async (operationId: string) => {
      const store = await dexieOpenLocalStore();
      try {
        await pendingOperationUpdate({
          localStore: store.repositories,
          clock: { now: () => new Date() },
        })({ pjcode, operationId, screenUrl });
      } finally {
        store.close();
      }
      reload();
    },
    [pjcode, reload, screenUrl],
  );
  const discard = useCallback(
    async (operationId: string) => {
      const store = await dexieOpenLocalStore();
      try {
        await pendingOperationDelete({
          localStore: store.repositories,
          clock: { now: () => new Date() },
        })({ pjcode, operationId, screenUrl });
      } finally {
        store.close();
      }
      reload();
    },
    [pjcode, reload, screenUrl],
  );
  return { entries, resend, discard };
};
