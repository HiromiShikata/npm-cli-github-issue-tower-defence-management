import {
  formatFullTimestamp,
  formatRefreshInterval,
  formatRelativeTime,
  formatSnapshotAge,
} from './relativeTime';

const now = Date.parse('2026-06-19T12:00:00.000Z');

describe('formatRelativeTime', () => {
  it('returns just now for very recent times', () => {
    expect(formatRelativeTime('2026-06-19T11:59:30.000Z', now)).toBe(
      'just now',
    );
  });

  it('returns minutes ago', () => {
    expect(formatRelativeTime('2026-06-19T11:45:00.000Z', now)).toBe(
      '15 minutes ago',
    );
  });

  it('uses singular for one minute', () => {
    expect(formatRelativeTime('2026-06-19T11:59:00.000Z', now)).toBe(
      '1 minute ago',
    );
  });

  it('returns hours ago', () => {
    expect(formatRelativeTime('2026-06-19T09:00:00.000Z', now)).toBe(
      '3 hours ago',
    );
  });

  it('returns yesterday for one day', () => {
    expect(formatRelativeTime('2026-06-18T12:00:00.000Z', now)).toBe(
      'yesterday',
    );
  });

  it('returns days ago for under a month', () => {
    expect(formatRelativeTime('2026-06-09T12:00:00.000Z', now)).toBe(
      '10 days ago',
    );
  });

  it('returns month and day for 30+ days in the same UTC year', () => {
    expect(formatRelativeTime('2026-05-01T12:00:00.000Z', now)).toBe('May 1');
  });

  it('includes the UTC year when the date is in a prior year', () => {
    const result = formatRelativeTime('2025-12-01T12:00:00.000Z', now);
    expect(result).toContain('2025');
    expect(result).toContain('Dec');
  });

  it('uses UTC date boundary for the same-year check', () => {
    const nowEndOf2025 = Date.parse('2025-12-31T23:59:59.000Z');
    const result = formatRelativeTime('2025-10-01T00:00:00.000Z', nowEndOf2025);
    expect(result).toContain('Oct');
    expect(result).not.toContain('2025');
  });

  it.each([
    ['2026-05-01T12:00:00.000Z', 'May 1'],
    ['2025-12-01T12:00:00.000Z', 'Dec 1, 2025'],
  ])(
    'does not call the date formatter for dates older than 30 days: %s',
    (iso, expected) => {
      const toLocaleDateString = jest.spyOn(
        Date.prototype,
        'toLocaleDateString',
      );
      try {
        expect(formatRelativeTime(iso, now)).toBe(expected);
        expect(toLocaleDateString).not.toHaveBeenCalled();
      } finally {
        toLocaleDateString.mockRestore();
      }
    },
  );

  it('returns an empty string for an invalid date', () => {
    expect(formatRelativeTime('nonsense', now)).toBe('');
  });
});

describe('formatSnapshotAge', () => {
  it('returns 0s ago for a future timestamp', () => {
    const futureNow = Date.parse('2026-06-19T12:00:00.000Z');
    expect(formatSnapshotAge('2026-06-19T12:00:05.000Z', futureNow)).toBe(
      '0s ago',
    );
  });

  it('returns seconds ago for times under one minute', () => {
    const base = Date.parse('2026-06-19T12:00:30.000Z');
    expect(formatSnapshotAge('2026-06-19T12:00:00.000Z', base)).toBe('30s ago');
  });

  it('returns minutes ago for times under one hour', () => {
    const base = Date.parse('2026-06-19T12:05:00.000Z');
    expect(formatSnapshotAge('2026-06-19T12:00:00.000Z', base)).toBe('5m ago');
  });

  it('returns hours ago for times under one day', () => {
    const base = Date.parse('2026-06-19T15:00:00.000Z');
    expect(formatSnapshotAge('2026-06-19T12:00:00.000Z', base)).toBe('3h ago');
  });

  it('returns days ago for times over one day', () => {
    const base = Date.parse('2026-06-22T12:00:00.000Z');
    expect(formatSnapshotAge('2026-06-19T12:00:00.000Z', base)).toBe('3d ago');
  });

  it('returns empty string for an invalid date', () => {
    expect(formatSnapshotAge('nonsense', now)).toBe('');
  });
});

describe('formatFullTimestamp', () => {
  it('formats a UTC timestamp in ja-JP locale', () => {
    expect(formatFullTimestamp('2026-06-19T09:05:00.000Z')).toMatch(
      /2026.06.19.09.05/,
    );
  });

  it('returns empty string for invalid input', () => {
    expect(formatFullTimestamp('nonsense')).toBe('');
  });

  it.each([
    '2026-12-05T03:07:00.000Z',
    '2026-06-19T09:05:00.000Z',
    '2025-01-09T18:00:00.000Z',
  ])(
    'formats %s exactly as the ja-JP UTC locale string of that instant',
    (iso) => {
      const expected = new Date(Date.parse(iso)).toLocaleString('ja-JP', {
        timeZone: 'UTC',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
      expect(formatFullTimestamp(iso)).toBe(expected);
    },
  );

  it('calls Date.prototype.toLocaleString at most once when formatting 200 rows', () => {
    const base = Date.parse('2026-06-19T09:05:00.000Z');
    const spy = jest.spyOn(Date.prototype, 'toLocaleString');
    try {
      for (let row = 0; row < 200; row++) {
        formatFullTimestamp(new Date(base + row * 60000).toISOString());
      }
      expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('formatRefreshInterval', () => {
  it.each([
    [60000, '1m'],
    [120000, '2m'],
    [30000, '30s'],
    [90000, '90s'],
  ])('formats %d ms as %s', (intervalMs, expected) => {
    expect(formatRefreshInterval(intervalMs)).toBe(expected);
  });
});
