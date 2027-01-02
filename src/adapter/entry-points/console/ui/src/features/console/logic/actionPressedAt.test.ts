import { withActionPressedAt } from './actionPressedAt';

describe('withActionPressedAt', () => {
  it('adds the button press time to the request body in ISO UTC form', () => {
    expect(
      withActionPressedAt(
        { actionId: 'action-1', url: 'https://github.com/a/r/issues/1' },
        Date.parse('2026-10-25T00:00:01.234Z'),
      ),
    ).toEqual({
      actionId: 'action-1',
      url: 'https://github.com/a/r/issues/1',
      pressedAt: '2026-10-25T00:00:01.234Z',
    });
  });

  it('does not change the request body it was given', () => {
    const requestBody = { actionId: 'action-1' };
    withActionPressedAt(requestBody, Date.parse('2026-10-25T00:00:01.234Z'));
    expect(requestBody).toEqual({ actionId: 'action-1' });
  });
});
