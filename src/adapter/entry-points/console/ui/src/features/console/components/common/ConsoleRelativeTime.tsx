import { useConsoleNow } from '../../hooks/useConsoleNow';
import { formatRelativeTime } from '../../logic/relativeTime';

type ConsoleRelativeTimeProps = { iso: string; now?: number };

const ConsoleRelativeTimeWithNow = ({
  iso,
  now,
}: {
  iso: string;
  now: number;
}) => <>{formatRelativeTime(iso, now)}</>;

const ConsoleRelativeTimeLive = ({ iso }: { iso: string }) => {
  const clockNow = useConsoleNow();
  return <>{formatRelativeTime(iso, clockNow)}</>;
};

export const ConsoleRelativeTime = ({ iso, now }: ConsoleRelativeTimeProps) =>
  now === undefined ? (
    <ConsoleRelativeTimeLive iso={iso} />
  ) : (
    <ConsoleRelativeTimeWithNow iso={iso} now={now} />
  );
