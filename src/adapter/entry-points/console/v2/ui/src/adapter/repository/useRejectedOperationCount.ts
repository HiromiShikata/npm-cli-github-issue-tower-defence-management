import { useEffect, useRef, useState } from 'react';
import {
  type RejectedOperationCountState,
  unavailable,
} from '../../usecase/rejectedOperationCountState';
import { dexieOpenLocalStore } from './dexieLocalStore';
import { rejectedOperationCountWatch } from './rejectedOperationCountWatch';

export const useRejectedOperationCount = (
  pjcode: string,
  screenUrl: string,
): RejectedOperationCountState => {
  const [count, setCount] = useState<RejectedOperationCountState>(() =>
    unavailable('loading'),
  );
  const previousPjcode = useRef(pjcode);

  useEffect(() => {
    if (previousPjcode.current !== pjcode) {
      previousPjcode.current = pjcode;
      setCount(unavailable('loading'));
    }
    let active = true;
    let stop: (() => void) | undefined;
    let store: Awaited<ReturnType<typeof dexieOpenLocalStore>> | undefined;
    void dexieOpenLocalStore()
      .then((openedStore) => {
        if (!active) {
          openedStore.close();
          return;
        }
        store = openedStore;
        stop = rejectedOperationCountWatch({
          localStore: openedStore.repositories,
          clock: { now: () => new Date() },
          pjcode,
          screenUrl,
          onChange: setCount,
        });
      })
      .catch((error: unknown) => {
        if (!active) return;
        console.error(error);
        setCount(unavailable(error));
      });
    return () => {
      active = false;
      stop?.();
      store?.close();
    };
  }, [pjcode, screenUrl]);

  return count;
};
