import {
  inboundHourStartIsoOf,
  splitWakePendingDue,
  wakeDecisionOf,
} from './inboundWakeSelection';
import type { WakeIssueSnapshot } from './inboundWakeSelection';

describe('inbound wake selection', () => {
  it.each([
    {
      nowIso: '2026-12-13T11:59:59.000Z',
      due: false,
    },
    {
      nowIso: '2026-12-13T12:00:00.000Z',
      due: true,
    },
  ])(
    'uses the exact UTC hour boundary for a 11:49:00Z entry',
    ({ nowIso, due }) => {
      const pending = {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/1',
        recordedAtIso: '2026-12-13T11:49:00.000Z',
      };
      const split = splitWakePendingDue([pending], nowIso);

      expect(split.due).toEqual(due ? [pending] : []);
      expect(split.notDue).toEqual(due ? [] : [pending]);
    },
  );

  it('uses UTC hour boundaries and preserves pending order', () => {
    expect(inboundHourStartIsoOf('2026-12-13T16:42:11.123Z')).toBe(
      '2026-12-13T16:00:00.000Z',
    );
    const pending = [
      {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
        recordedAtIso: '2026-12-13T15:59:59.000Z',
      },
      {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/1',
        recordedAtIso: '2026-12-13T16:00:00.000Z',
      },
    ];
    expect(splitWakePendingDue(pending, '2026-12-13T16:42:11.123Z')).toEqual({
      due: [pending[0]],
      notDue: [pending[1]],
    });
  });

  it('applies the documented decision precedence', () => {
    const cases: [WakeIssueSnapshot | null, string][] = [
      [null, 'notFound'],
      [
        { url: 'u', status: 'Todo by human', isClosed: true, isPr: true },
        'closed',
      ],
      [
        { url: 'u', status: 'Todo by human', isClosed: false, isPr: true },
        'pullRequest',
      ],
      [
        { url: 'u', status: 'Todo by human', isClosed: false, isPr: false },
        'todoByHuman',
      ],
      [
        { url: 'u', status: 'In Tmux by human', isClosed: false, isPr: false },
        'inTmuxByHuman',
      ],
      [{ url: 'u', status: 'Done', isClosed: false, isPr: false }, 'done'],
      [
        { url: 'u', status: 'Preparation', isClosed: false, isPr: false },
        'preparation',
      ],
      [{ url: 'u', status: 'Icebox', isClosed: false, isPr: false }, 'wake'],
      [{ url: 'u', status: 'Disabled', isClosed: false, isPr: false }, 'wake'],
      [
        { url: 'u', status: 'Awaiting Owner', isClosed: false, isPr: false },
        'wake',
      ],
    ];
    for (const [snapshot, kind] of cases) {
      const expected =
        kind === 'wake' ? { kind: 'wake' } : { kind, reason: kind };
      expect(wakeDecisionOf(snapshot)).toEqual(expected);
    }
  });
});
