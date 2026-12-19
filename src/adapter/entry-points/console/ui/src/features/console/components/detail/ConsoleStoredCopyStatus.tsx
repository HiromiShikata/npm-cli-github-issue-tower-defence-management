export type ConsoleStoredCopyStatusProps = { syncedAt: string | null; nowIso: string };

export const ConsoleStoredCopyStatus = ({ syncedAt, nowIso }: ConsoleStoredCopyStatusProps) => {
  if (syncedAt === null) return <span>No copy on this device yet</span>;
  const ageMinutes = Math.max(0, Math.round((Date.parse(nowIso) - Date.parse(syncedAt)) / 60000));
  const age = ageMinutes < 60 ? `${ageMinutes}m ago` : `${Math.floor(ageMinutes / 60)}h ago`;
  return <span>Copy from {age}</span>;
};
