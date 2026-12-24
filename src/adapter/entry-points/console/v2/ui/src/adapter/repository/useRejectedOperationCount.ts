import { liveQuery } from 'dexie';
import { useEffect, useState } from 'react';
import { DexieLocalStoreDatabase } from './dexieLocalStoreDatabase';

export const useRejectedOperationCount = (pjcode: string): number => {
  const [count, setCount] = useState(0);

  useEffect(() => {
    const database = new DexieLocalStoreDatabase(window.indexedDB);
    const subscription = liveQuery(async () => {
      const rows = await database.pendingOperations
        .where('pjcode')
        .equals(pjcode)
        .toArray();
      return rows.filter((row) => row.state === 'Rejected').length;
    }).subscribe({
      next: setCount,
      error: () => setCount(0),
    });
    return () => {
      subscription.unsubscribe();
      database.close();
    };
  }, [pjcode]);

  return count;
};
