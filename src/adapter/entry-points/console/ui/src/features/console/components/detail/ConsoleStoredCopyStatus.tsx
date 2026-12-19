export type ConsoleStoredCopyStatusProps = {
  syncedAt: string | null;
  nowIso: string;
  copyKind?: 'pr-detail';
};

export const ConsoleStoredCopyStatus = ({
  syncedAt,
  nowIso,
  copyKind,
}: ConsoleStoredCopyStatusProps) => {
  if (copyKind === 'pr-detail')
    return <span>PR detail is not stored on this device</span>;
  if (syncedAt === null) return <span>No copy on this device yet</span>;
  const ageMinutes = Math.max(
    0,
    Math.round((Date.parse(nowIso) - Date.parse(syncedAt)) / 60000),
  );
  const age =
    ageMinutes < 60
      ? `${ageMinutes}m ago`
      : `${Math.floor(ageMinutes / 60)}h ago`;
  return (
    <>
      <span>Stored copy · synced {age}</span>
      <span>Copy from {age}</span>
    </>
  );
};
