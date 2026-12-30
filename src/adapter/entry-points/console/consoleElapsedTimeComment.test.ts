import {
  CONSOLE_ELAPSED_TIME_MARKER,
  appendConsoleElapsedTimeLine,
  formatConsoleElapsedTimeLine,
  isConsoleElapsedTimeCommentBody,
  shouldRecordConsoleElapsedTime,
  stripConsoleElapsedTimeLine,
} from './consoleElapsedTimeComment';

describe('console elapsed time comment helpers', () => {
  test('formats the elapsed line as one compact JSON object followed by the marker', () => {
    expect(
      formatConsoleElapsedTimeLine({
        openedToActionMs: 79_123,
        action: 'set_status',
        value: 'In Tmux by human',
      }),
    ).toBe(
      `{"openedToActionMs":79123,"action":"set_status","value":"In Tmux by human"}${CONSOLE_ELAPSED_TIME_MARKER}`,
    );
  });

  test('omits the value key when the action sets no value', () => {
    expect(
      formatConsoleElapsedTimeLine({ openedToActionMs: 0, action: 'comment' }),
    ).toBe(
      `{"openedToActionMs":0,"action":"comment"}${CONSOLE_ELAPSED_TIME_MARKER}`,
    );
  });

  test('keeps an empty value when the depended issue URL is cleared', () => {
    expect(
      formatConsoleElapsedTimeLine({
        openedToActionMs: 5,
        action: 'set_depended_issue_url',
        value: '',
      }),
    ).toBe(
      `{"openedToActionMs":5,"action":"set_depended_issue_url","value":""}${CONSOLE_ELAPSED_TIME_MARKER}`,
    );
  });

  test('keeps the exact millisecond value without rounding', () => {
    const line = formatConsoleElapsedTimeLine({
      openedToActionMs: 3_599_999,
      action: 'snooze_1hour',
      value: '17',
    });
    expect(JSON.parse(line.replace(CONSOLE_ELAPSED_TIME_MARKER, ''))).toEqual({
      openedToActionMs: 3_599_999,
      action: 'snooze_1hour',
      value: '17',
    });
  });

  test('appends a formatted line after the original comment body', () => {
    const line = formatConsoleElapsedTimeLine({
      openedToActionMs: 192_000,
      action: 'snooze_1day',
      value: '2026-11-29',
    });
    expect(appendConsoleElapsedTimeLine('既存のコメント', line)).toBe(
      `既存のコメント\n\n${line}`,
    );
  });

  test('recognizes and strips a legacy Japanese elapsed line already on GitHub', () => {
    const legacy = `コンソールで開いてから 1分19秒 で「操作」を押しました${CONSOLE_ELAPSED_TIME_MARKER}`;
    const body = `本文\n\n${legacy}`;
    expect(isConsoleElapsedTimeCommentBody(legacy)).toBe(true);
    expect(stripConsoleElapsedTimeLine(body)).toBe('本文');
  });

  test.each([
    ['plain body', '本文', false],
    ['marked body', `本文${CONSOLE_ELAPSED_TIME_MARKER}`, true],
  ])('detects elapsed marker in %s', (_name, body, expected) => {
    expect(isConsoleElapsedTimeCommentBody(body)).toBe(expected);
  });

  test.each([
    [
      'body with suffix',
      `本文\n\n経過行${CONSOLE_ELAPSED_TIME_MARKER}`,
      '本文',
    ],
    ['elapsed-only body', `経過行${CONSOLE_ELAPSED_TIME_MARKER}`, ''],
    [
      'different final suffix',
      `本文\n経過行${CONSOLE_ELAPSED_TIME_MARKER}`,
      `本文\n経過行${CONSOLE_ELAPSED_TIME_MARKER}`,
    ],
    [
      'marker in earlier text',
      `経過行${CONSOLE_ELAPSED_TIME_MARKER}\n\n本文`,
      `経過行${CONSOLE_ELAPSED_TIME_MARKER}\n\n本文`,
    ],
  ])('strips only a terminal elapsed line for %s', (_name, body, expected) => {
    expect(stripConsoleElapsedTimeLine(body)).toBe(expected);
  });

  test('strips an operation marker before checking for a terminal elapsed line', () => {
    const operationMarker = '<!-- tdpm-operation: action-1/comment-0 -->';
    const elapsedLine = `${formatConsoleElapsedTimeLine({
      openedToActionMs: 1,
      action: 'comment',
    })}`;

    expect(
      stripConsoleElapsedTimeLine(`本文\n\n${elapsedLine}\n${operationMarker}`),
    ).toBe('本文');
  });

  test.each([
    ['https://github.com/HiromiShikata/repo/issues/1', true],
    ['https://github.com/HiromiShikata/repo/pull/2', true],
    ['https://github.com/other-owner/repo/issues/1', false],
    ['https://github.com/HiromiShikata/repo/commit/abc', false],
    ['not a github url', false],
  ])(
    'allows elapsed recording only for owner repository item URL %s',
    (url, expected) => {
      expect(shouldRecordConsoleElapsedTime(url)).toBe(expected);
    },
  );
});
