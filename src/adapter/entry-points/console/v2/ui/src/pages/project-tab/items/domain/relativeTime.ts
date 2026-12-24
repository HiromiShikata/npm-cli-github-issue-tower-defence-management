export const formatRelativeTime = (date: Date, now: Date): string => {
  const seconds = Math.max(
    0,
    Math.floor((now.getTime() - date.getTime()) / 1000),
  );
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
};

export const formatFullTimestamp = (date: Date): string =>
  date
    .toISOString()
    .slice(0, 16)
    .replace('-', '/')
    .replace('-', '/')
    .replace('T', ' ');
