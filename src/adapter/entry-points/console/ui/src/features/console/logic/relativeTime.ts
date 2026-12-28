const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60 * MS_PER_SECOND;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;

const RELATIVE_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
});
const RELATIVE_DATE_WITH_YEAR_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
});

export const formatRelativeTime = (iso: string, now: number): string => {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) {
    return '';
  }
  const diff = now - then;
  if (diff < 45 * MS_PER_SECOND) {
    return 'just now';
  }
  if (diff < MS_PER_HOUR) {
    const minutes = Math.round(diff / MS_PER_MINUTE);
    return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  }
  if (diff < MS_PER_DAY) {
    const hours = Math.round(diff / MS_PER_HOUR);
    return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  }
  const days = Math.round(diff / MS_PER_DAY);
  if (days === 1) {
    return 'yesterday';
  }
  if (days < 30) {
    return `${days} days ago`;
  }
  const date = new Date(then);
  const sameYear = date.getUTCFullYear() === new Date(now).getUTCFullYear();
  return (
    sameYear ? RELATIVE_DATE_FORMATTER : RELATIVE_DATE_WITH_YEAR_FORMATTER
  ).format(date);
};

export const formatSnapshotAge = (iso: string, now: number): string => {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) {
    return '';
  }
  const diff = now - then;
  if (diff < 0) {
    return '0s ago';
  }
  if (diff < MS_PER_MINUTE) {
    const seconds = Math.floor(diff / MS_PER_SECOND);
    return `${seconds}s ago`;
  }
  if (diff < MS_PER_HOUR) {
    const minutes = Math.floor(diff / MS_PER_MINUTE);
    return `${minutes}m ago`;
  }
  if (diff < MS_PER_DAY) {
    const hours = Math.floor(diff / MS_PER_HOUR);
    return `${hours}h ago`;
  }
  const days = Math.floor(diff / MS_PER_DAY);
  return `${days}d ago`;
};

const FULL_TIMESTAMP_FORMATTER = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'UTC',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

export const formatFullTimestamp = (iso: string): string => {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) {
    return '';
  }
  return FULL_TIMESTAMP_FORMATTER.format(new Date(then));
};

export const formatRefreshInterval = (intervalMs: number): string => {
  if (intervalMs >= MS_PER_MINUTE && intervalMs % MS_PER_MINUTE === 0) {
    return `${intervalMs / MS_PER_MINUTE}m`;
  }
  return `${Math.round(intervalMs / MS_PER_SECOND)}s`;
};
