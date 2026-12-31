import { useEffect, useState } from 'react';
import {
  type DexieLocalStore,
  dexieOpenLocalStore,
} from '../../../../../adapter/repository/dexieLocalStore';
import type { Clock } from '../../../../../usecase/adapter-interface/clock';
import {
  type StoryTabScreenLoadResult,
  storyTabScreenLoad,
} from './storyTabScreenLoad';

export type StoryTabScreenState =
  { kind: 'loading' } | StoryTabScreenLoadResult;

const systemClock: Clock = { now: () => new Date() };

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const useStoryTabScreen = (
  pjcode: string,
  screenUrl: string,
): StoryTabScreenState => {
  const [state, setState] = useState<StoryTabScreenState>({
    kind: 'loading',
  });

  useEffect(() => {
    let isCurrent = true;

    const load = async () => {
      setState({ kind: 'loading' });
      let store: DexieLocalStore | null = null;
      try {
        store = await dexieOpenLocalStore();
        const result = await storyTabScreenLoad({
          localStore: store.repositories,
          clock: systemClock,
          pjcode,
          screenUrl,
        });
        if (isCurrent) setState(result);
      } catch (error) {
        if (isCurrent)
          setState({ kind: 'failed', message: errorMessage(error) });
      } finally {
        store?.close();
      }
    };

    void load();
    return () => {
      isCurrent = false;
    };
  }, [pjcode, screenUrl]);

  return state;
};
