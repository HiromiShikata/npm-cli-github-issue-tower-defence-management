/* eslint-disable @typescript-eslint/no-unsafe-call -- the contract module is added by the implementation task. */
import {
  NEW_TASK_RESERVATION_WINDOW_MS,
  newTaskCapWaitMilliseconds,
  recentNewTaskReservations,
  releaseNewTaskSlot,
  reserveNewTaskSlot,
} from './newTaskReservation';

describe('new-task reservations', () => {
  const now = '2026-12-14T00:00:00.000Z';

  it('keeps only reservations strictly newer than the window boundary', () => {
    const boundary = new Date(
      Date.parse(now) - NEW_TASK_RESERVATION_WINDOW_MS,
    ).toISOString();
    expect(
      recentNewTaskReservations([boundary, '2026-12-13T23:50:00.001Z'], now),
    ).toEqual(['2026-12-13T23:50:00.001Z']);
  });

  it('reserves a slot after pruning recent reservations', () => {
    expect(reserveNewTaskSlot(['2020-01-01T00:00:00.000Z'], now, 1)).toEqual({
      reserved: true,
      reservations: [now],
    });
  });

  it('does not reserve when the maximum is already reached', () => {
    const existing = ['2026-12-13T23:55:00.000Z'];
    expect(reserveNewTaskSlot(existing, now, 1)).toEqual({
      reserved: false,
      reservations: existing,
    });
  });

  it('releases only the last matching reservation', () => {
    expect(
      releaseNewTaskSlot(
        ['2026-12-13T23:55:00.000Z', '2026-12-13T23:55:00.000Z'],
        '2026-12-13T23:55:00.000Z',
      ),
    ).toEqual(['2026-12-13T23:55:00.000Z']);
  });

  it('leaves reservations unchanged when the value is missing', () => {
    const reservations = ['2026-12-13T23:55:00.000Z'];
    expect(
      releaseNewTaskSlot(reservations, '2026-12-13T23:56:00.000Z'),
    ).toEqual(reservations);
  });

  it('waits zero when the recent count is below the maximum', () => {
    expect(newTaskCapWaitMilliseconds([], now, 1)).toBe(0);
  });

  it('waits until the oldest reservation in the capped set expires', () => {
    expect(
      newTaskCapWaitMilliseconds(
        ['2026-12-13T23:55:00.000Z', '2026-12-13T23:58:00.000Z'],
        now,
        2,
      ),
    ).toBe(5 * 60 * 1000);
  });
});
