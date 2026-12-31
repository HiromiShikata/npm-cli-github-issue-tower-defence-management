import { describe, expect, it } from 'vitest';
import { formatFullTimestamp, formatRelativeTime } from './relativeTime';

describe('item tab time text', () => {
  const now = new Date('2026-12-24T12:00:00.000Z');

  it.each([
    [new Date('2026-12-24T11:59:30.000Z'), 'just now'],
    [new Date('2026-12-24T11:45:00.000Z'), '15 minutes ago'],
    [new Date('2026-12-24T09:00:00.000Z'), '3 hours ago'],
    [new Date('2026-12-23T12:00:00.000Z'), 'yesterday'],
    [new Date('2026-12-20T12:00:00.000Z'), '4 days ago'],
  ] as const)('formats %s as %s', (date, expected) => {
    expect(formatRelativeTime(date, now)).toBe(expected);
  });

  it('formats the full timestamp in UTC', () => {
    expect(formatFullTimestamp(new Date('2026-12-24T03:04:00.000Z'))).toBe(
      '2026/12/24 03:04',
    );
  });
});
