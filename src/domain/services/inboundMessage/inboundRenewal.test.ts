import {
  GMAIL_WATCH_RENEWAL_MARGIN_MINUTES,
  needsRenewal,
} from './inboundRenewal';

describe('needsRenewal', () => {
  it.each([
    {
      expiresAtIso: null,
      nowIso: '2026-12-13T00:00:00Z',
      marginMinutes: 60,
      expected: true,
    },
    {
      expiresAtIso: '2026-12-13T02:00:00Z',
      nowIso: '2026-12-13T00:00:00Z',
      marginMinutes: 60,
      expected: false,
    },
    {
      expiresAtIso: '2026-12-13T01:00:00Z',
      nowIso: '2026-12-13T00:00:00Z',
      marginMinutes: 60,
      expected: true,
    },
    {
      expiresAtIso: '2025-12-13T00:00:00Z',
      nowIso: '2026-12-13T00:00:00Z',
      marginMinutes: 60,
      expected: true,
    },
  ])(
    '$expiresAtIso returns $expected',
    ({ expiresAtIso, nowIso, marginMinutes, expected }) => {
      expect(needsRenewal({ expiresAtIso, nowIso, marginMinutes })).toBe(
        expected,
      );
    },
  );
});

describe('Gmail watch daily renewal margin', () => {
  it('renews one day after the previous renewal of a seven-day watch', () => {
    const nowIso = '2026-12-14T00:00:00Z';
    const expiresAtIso = '2026-12-20T23:59:00Z';
    expect(
      needsRenewal({
        expiresAtIso,
        nowIso,
        marginMinutes: GMAIL_WATCH_RENEWAL_MARGIN_MINUTES,
      }),
    ).toBe(false);
    expect(
      needsRenewal({
        expiresAtIso: '2026-12-20T00:00:00Z',
        nowIso,
        marginMinutes: GMAIL_WATCH_RENEWAL_MARGIN_MINUTES,
      }),
    ).toBe(true);
  });
});
