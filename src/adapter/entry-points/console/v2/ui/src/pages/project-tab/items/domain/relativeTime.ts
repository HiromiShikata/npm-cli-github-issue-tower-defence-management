export const formatRelativeTime = (date: Date, now: Date): string => {
  const difference = now.getTime() - date.getTime();
  if (difference < 45_000) return 'just now';
  if (difference < 3_600_000) {
    const minutes = Math.round(difference / 60_000);
    return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  }
  if (difference < 86_400_000) {
    const hours = Math.round(difference / 3_600_000);
    return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  }
  const days = Math.round(difference / 86_400_000);
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  const sameYear = date.getUTCFullYear() === now.getUTCFullYear();
  return date.toLocaleDateString('en-US', {
    timeZone: 'UTC',
    year: sameYear ? undefined : 'numeric',
    month: 'short',
    day: 'numeric',
  });
};

export const formatFullTimestamp = (date: Date): string =>
  date.toLocaleDateString('ja-JP', {
    timeZone: 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }) +
  ' ' +
  date.toLocaleTimeString('ja-JP', {
    timeZone: 'UTC',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
