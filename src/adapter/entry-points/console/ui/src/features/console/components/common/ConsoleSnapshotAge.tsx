import { useConsoleNow } from '../../hooks/useConsoleNow';
import { formatSnapshotAge } from '../../logic/relativeTime';

type ConsoleSnapshotAgeProps = { iso: string; now?: number };

const ConsoleSnapshotAgeWithNow = ({
  iso,
  now,
}: {
  iso: string;
  now: number;
}) => <>{formatSnapshotAge(iso, now)}</>;

const ConsoleSnapshotAgeLive = ({ iso }: { iso: string }) => {
  const clockNow = useConsoleNow();
  return <>{formatSnapshotAge(iso, clockNow)}</>;
};

export const ConsoleSnapshotAge = ({ iso, now }: ConsoleSnapshotAgeProps) =>
  now === undefined ? (
    <ConsoleSnapshotAgeLive iso={iso} />
  ) : (
    <ConsoleSnapshotAgeWithNow iso={iso} now={now} />
  );
