import { useConsoleNow } from '../../hooks/useConsoleNow';
import { formatRelativeTime } from '../../logic/relativeTime';

export const ConsoleRelativeTime = ({ iso, now }: { iso: string; now?: number }) => {
  const clockNow = useConsoleNow(now === undefined);
  return <>{formatRelativeTime(iso, now ?? clockNow)}</>;
};
