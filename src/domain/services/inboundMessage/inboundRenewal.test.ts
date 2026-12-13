import { needsRenewal } from './inboundRenewal';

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
