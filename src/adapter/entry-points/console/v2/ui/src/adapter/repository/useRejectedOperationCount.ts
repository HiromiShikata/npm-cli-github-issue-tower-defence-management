import { liveQuery } from 'dexie';
import { useEffect, useState } from 'react';
import {
  counted,
  type RejectedOperationCountState,
  unavailable,
} from '../../usecase/rejectedOperationCountState';
import { DexieLocalStoreDatabase } from './dexieLocalStoreDatabase';

export const useRejectedOperationCount = (
  pjcode: string,
): RejectedOperationCountState => {
  const [count, setCount] = useState<RejectedOperationCountState>(() =>
    unavailable('loading'),
  );

  useEffect(() => {
    const database = new DexieLocalStoreDatabase(window.indexedDB);
    const subscription = liveQuery(async () => {
      const rows = await database.pendingOperations
        .where('pjcode')
        .equals(pjcode)
        .toArray();
      return rows.filter((row) => row.state === 'Rejected').length;
    }).subscribe({
      next: (value) => setCount(counted(value)),
      error: (error) => {
        console.error(error);
        setCount(unavailable(error));
      },
    });
    return () => {
      subscription.unsubscribe();
      database.close();
    };
  }, [pjcode]);

  return count;
};
