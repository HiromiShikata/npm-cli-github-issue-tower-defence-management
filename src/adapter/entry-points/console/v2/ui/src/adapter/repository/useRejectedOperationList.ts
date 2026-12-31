import { useCallback, useEffect, useState } from 'react';
import type { LocalStoreRepositories } from '../../usecase/adapter-interface/localStoreRepositories';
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
  const [repositories, setRepositories] =
    useState<LocalStoreRepositories | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const reload = useCallback(() => setReloadToken((token) => token + 1), []);

  useEffect(() => {
    if (!open) return;
    let active = true;
    let store: Awaited<ReturnType<typeof dexieOpenLocalStore>> | undefined;
    void dexieOpenLocalStore()
      .then((openedStore) => {
        if (!active) {
          openedStore.close();
          return;
        }
        store = openedStore;
        setRepositories(openedStore.repositories);
      })
      .catch((error: unknown) => console.error(error));
    return () => {
      active = false;
      setRepositories(null);
      store?.close();
    };
  }, [open]);

  useEffect(() => {
    void reloadToken;
    if (repositories === null) return;
    let active = true;
    void rejectedOperationListRead({ localStore: repositories })(pjcode).then(
      (loaded) => {
        if (active) setEntries(loaded);
      },
      (error: unknown) => console.error(error),
    );
    return () => {
      active = false;
    };
  }, [repositories, pjcode, reloadToken]);

  const resend = useCallback(
    async (operationId: string) => {
      if (repositories === null) return;
      await pendingOperationUpdate({
        localStore: repositories,
        clock: { now: () => new Date() },
      })({ pjcode, operationId, screenUrl });
      reload();
    },
    [pjcode, reload, repositories, screenUrl],
  );
  const discard = useCallback(
    async (operationId: string) => {
      if (repositories === null) return;
      await pendingOperationDelete({
        localStore: repositories,
        clock: { now: () => new Date() },
      })({ pjcode, operationId, screenUrl });
      reload();
    },
    [pjcode, reload, repositories, screenUrl],
  );
  return { entries, resend, discard };
};
