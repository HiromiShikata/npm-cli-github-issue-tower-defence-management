import { useCallback, useEffect, useState } from 'react';
import type { LocalStoreRepositories } from '../../usecase/adapter-interface/localStoreRepositories';
import { pendingOperationDelete } from '../../usecase/pendingOperationDelete';
import { pendingOperationUpdate } from '../../usecase/pendingOperationUpdate';
import {
  rejectedOperationChangeResultOf,
  rejectedOperationListReadResultOf,
} from '../../usecase/rejectedOperationChangeResult';
import {
  type RejectedOperationListEntry,
  rejectedOperationListRead,
} from '../../usecase/rejectedOperationListRead';
import { dexieOpenLocalStore } from './dexieLocalStore';

const CHANGE_FAILED_MESSAGE = 'Could not change the operation.';
const READ_FAILED_MESSAGE = 'Could not read the rejected operations.';

export const useRejectedOperationList = (
  pjcode: string,
  screenUrl: string,
  itemDetailProjectItemId: string | undefined,
  open: boolean,
) => {
  const [entries, setEntries] = useState<RejectedOperationListEntry[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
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
      .catch((error: unknown) => {
        if (!active) return;
        console.error(error);
        setFailure(READ_FAILED_MESSAGE);
      });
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
    void rejectedOperationListReadResultOf(() =>
      rejectedOperationListRead({ localStore: repositories })(pjcode),
    ).then((result) => {
      if (!active) return;
      if (result.kind === 'loaded') {
        setEntries(result.entries);
        return;
      }
      console.error(result.reason);
      setFailure(READ_FAILED_MESSAGE);
    });
    return () => {
      active = false;
    };
  }, [repositories, pjcode, reloadToken]);

  const change = useCallback(
    async (
      run: (localStore: LocalStoreRepositories) => Promise<{ kind: string }>,
    ) => {
      if (repositories === null) return;
      const result = await rejectedOperationChangeResultOf(() =>
        run(repositories),
      );
      if (result.kind === 'failed') {
        console.error(result.reason);
        setFailure(CHANGE_FAILED_MESSAGE);
      } else {
        setFailure(null);
      }
      reload();
    },
    [reload, repositories],
  );

  const resend = useCallback(
    (operationId: string) =>
      change((localStore) =>
        pendingOperationUpdate({
          localStore,
          clock: { now: () => new Date() },
        })({ pjcode, operationId, screenUrl, itemDetailProjectItemId }),
      ),
    [change, itemDetailProjectItemId, pjcode, screenUrl],
  );
  const discard = useCallback(
    (operationId: string) =>
      change((localStore) =>
        pendingOperationDelete({
          localStore,
          clock: { now: () => new Date() },
        })({ pjcode, operationId, screenUrl, itemDetailProjectItemId }),
      ),
    [change, itemDetailProjectItemId, pjcode, screenUrl],
  );
  return { entries, failure, resend, discard };
};
