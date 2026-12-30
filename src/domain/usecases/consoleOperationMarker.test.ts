import {
  buildConsoleOperationMarker,
  stripConsoleOperationMarker,
} from './consoleOperationMarker';

describe('console operation markers', () => {
  test('builds the fixed marker format', () => {
    expect(buildConsoleOperationMarker('action-1', 'comment-0')).toBe(
      '<!-- tdpm-operation: action-1/comment-0 -->',
    );
  });

  test.each([
    ['plain body', 'body', 'body'],
    [
      'marked body',
      'body\n<!-- tdpm-operation: action-1/comment-0 -->',
      'body',
    ],
    ['marker-only body', '<!-- tdpm-operation: action-1/comment-0 -->', ''],
    [
      'non-terminal marker',
      '<!-- tdpm-operation: action-1/comment-0 -->\nbody',
      '<!-- tdpm-operation: action-1/comment-0 -->\nbody',
    ],
  ])('strips only a terminal marker for %s', (_name, body, expected) => {
    expect(stripConsoleOperationMarker(body)).toBe(expected);
  });
});
