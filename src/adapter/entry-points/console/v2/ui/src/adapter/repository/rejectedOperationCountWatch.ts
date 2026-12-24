import type { Clock } from '../../usecase/adapter-interface/clock';
import type { LocalStoreRepositories } from '../../usecase/adapter-interface/localStoreRepositories';
import { pendingOperationRejectedCountRead } from '../../usecase/pendingOperationRejectedCountRead';
import {
  counted,
  type RejectedOperationCountState,
  unavailable,
} from '../../usecase/rejectedOperationCountState';
import { screenSnapshotReload } from '../../usecase/screenSnapshotReload';
import { screenSnapshotSaveSubscribe } from './screenSnapshotSaveEvents';

export const rejectedOperationCountWatch = ({
  localStore,
  clock,
  pjcode,
  screenUrl,
  onChange,
}: {
  localStore: LocalStoreRepositories;
  clock: Clock;
  pjcode: string;
  screenUrl: string;
  onChange: (state: RejectedOperationCountState) => void;
}): (() => void) => {
  let active = true;
  let starting = true;
  const unsubscribe = screenSnapshotSaveSubscribe((screen) => {
    if (
      active &&
      !starting &&
      screen.snapshot.screenUrl === screenUrl &&
      screen.project.pjcode === pjcode
    )
      onChange(counted(screen.rejectedOperationCount));
  });

  void (async () => {
    try {
      const result = await screenSnapshotReload({ localStore, clock })({
        pjcode,
        screenUrl,
      });
      if (!active) return;
      starting = false;
      if (result.kind === 'reloaded') {
        onChange(counted(result.screen.rejectedOperationCount));
        return;
      }
      onChange(
        counted(
          await pendingOperationRejectedCountRead({ localStore })(pjcode),
        ),
      );
    } catch (error: unknown) {
      if (!active) return;
      starting = false;
      console.error(error);
      onChange(unavailable(error));
    }
  })();

  return () => {
    active = false;
    unsubscribe();
  };
};
