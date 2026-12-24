import { useEffect, useState } from 'react';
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

  useEffect(() => {
    let stop: (() => void) | undefined;
    let active = true;
    void dexieOpenLocalStore()
      .then((store) => {
        if (!active) {
          store.close();
          return;
        }
        stop = rejectedOperationCountWatch({
          localStore: store.repositories,
          clock: { now: () => new Date() },
          pjcode,
          screenUrl,
          onChange: setCount,
        });
        const originalStop = stop;
        stop = () => {
          originalStop();
          store.close();
        };
      })
      .catch((error: unknown) => {
        if (!active) return;
        console.error(error);
        setCount(unavailable(error));
      });
    return () => {
      active = false;
      stop?.();
    };
  }, [pjcode, screenUrl]);

  return count;
};
