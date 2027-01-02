import {
  consoleSetStatusValueOf,
  formatConsoleElapsedTimeLine,
} from './consoleElapsedTimeComment';

describe('consoleSetStatusValueOf', () => {
  it.each([
    {
      name: 'reads a set status value from a formatted elapsed time line',
      body: formatConsoleElapsedTimeLine({
        openedToActionMs: 100,
        action: 'set_status',
        value: 'Preparation',
      }),
      expected: 'Preparation',
    },
    {
      name: 'ignores another action',
      body: formatConsoleElapsedTimeLine({
        openedToActionMs: 100,
        action: 'click',
        value: 'Preparation',
      }),
      expected: null,
    },
    {
      name: 'ignores malformed marker content',
      body: '{not-json}<!-- tdpm-console-elapsed-time -->',
      expected: null,
    },
    {
      name: 'returns null when no marker exists',
      body: 'ordinary comment',
      expected: null,
    },
  ])('$name', ({ body, expected }) => {
    expect(consoleSetStatusValueOf(body)).toBe(expected);
  });
});
