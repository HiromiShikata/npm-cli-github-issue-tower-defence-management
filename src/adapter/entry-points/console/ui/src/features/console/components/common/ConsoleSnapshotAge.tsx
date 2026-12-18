import { useConsoleNow } from '../../hooks/useConsoleNow';
import { formatSnapshotAge } from '../../logic/relativeTime';

export const ConsoleSnapshotAge = ({ iso, now }: { iso: string; now?: number }) => {
  const clockNow = useConsoleNow(now === undefined);
  return <>{formatSnapshotAge(iso, now ?? clockNow)}</>;
};
