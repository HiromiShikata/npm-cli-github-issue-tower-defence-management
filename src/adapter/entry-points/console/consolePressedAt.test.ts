import { pressedAtOf } from './consolePressedAt';

describe('pressedAtOf', () => {
  const receivedAt = '2026-10-25T00:00:05.000Z';
  const nowMs = Date.parse('2026-10-25T00:00:10.000Z');

  it('returns the button press time sent in the request body', () => {
    expect(
      pressedAtOf(
        { pressedAt: '2026-10-25T00:00:01.234Z' },
        receivedAt,
        nowMs,
      ),
    ).toBe('2026-10-25T00:00:01.234Z');
  });

  it('falls back to the server receipt time when the body has no press time', () => {
    expect(pressedAtOf({}, receivedAt, nowMs)).toBe(receivedAt);
  });

  it('falls back to the server receipt time when the press time is not a string', () => {
    expect(pressedAtOf({ pressedAt: 1761350401234 }, receivedAt, nowMs)).toBe(
      receivedAt,
    );
  });

  it('falls back to the server receipt time when the press time cannot be read', () => {
    expect(pressedAtOf({ pressedAt: 'not-a-time' }, receivedAt, nowMs)).toBe(
      receivedAt,
    );
    expect(
      pressedAtOf(
        { pressedAt: '2026-10-25T09:00:01+09:00' },
        receivedAt,
        nowMs,
      ),
    ).toBe(receivedAt);
  });

  it('falls back to the server receipt time when the press time is later than the server clock', () => {
    expect(
      pressedAtOf({ pressedAt: '2026-10-25T00:00:11.000Z' }, receivedAt, nowMs),
    ).toBe(receivedAt);
  });
});
