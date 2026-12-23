import { fireEvent, render, screen, within } from '@testing-library/react';
import {
  ConsoleOfflineSubmitBar,
  type ConsoleOfflineSubmitBarProps,
  type ConsoleOfflineSubmitBarState,
  formatConsoleOfflineSubmitLabel,
  formatLocalClock,
  resolveConsoleOfflineSubmitBarState,
} from './ConsoleOfflineSubmitBar';

const queuedItems = [
  { id: 'a', label: '#35360 Status → Done', reason: null },
  { id: 'b', label: '#35356 comment "ok"', reason: null },
];
const failedItems = [
  {
    id: 'c',
    label: '#35356 comment "ok"',
    reason: '422 Validation Failed',
  },
];

const baseProps = (
  overrides: Partial<ConsoleOfflineSubmitBarProps> = {},
): ConsoleOfflineSubmitBarProps => ({
  isOnline: true,
  dataGeneratedAt: null,
  nextCheckAt: null,
  queued: [],
  failed: [],
  flush: null,
  onRetry: () => undefined,
  onRetryAll: () => undefined,
  onDiscard: () => undefined,
  ...overrides,
});

describe('resolveConsoleOfflineSubmitBarState', () => {
  it.each<
    [
      string,
      Parameters<typeof resolveConsoleOfflineSubmitBarState>[0],
      ConsoleOfflineSubmitBarState,
    ]
  >([
    [
      'online with nothing queued or failed',
      { isOnline: true, queued: [], failed: [], flush: null },
      'hidden',
    ],
    [
      'offline',
      { isOnline: false, queued: queuedItems, failed: [], flush: null },
      'offline',
    ],
    [
      'offline with zero queued',
      { isOnline: false, queued: [], failed: [], flush: null },
      'offline',
    ],
    [
      'online while sending the queue',
      {
        isOnline: true,
        queued: queuedItems,
        failed: [],
        flush: { sent: 1, total: 3 },
      },
      'flushing',
    ],
    [
      'online after the last item was sent',
      { isOnline: true, queued: [], failed: [], flush: { sent: 3, total: 3 } },
      'hidden',
    ],
    [
      'online with items the server rejected',
      { isOnline: true, queued: [], failed: failedItems, flush: null },
      'failed',
    ],
  ])('%s resolves to %s', (_name, props, expected) => {
    expect(resolveConsoleOfflineSubmitBarState(props)).toBe(expected);
  });
});

describe('formatLocalClock', () => {
  it('formats an ISO time as zero-padded local HH:MM and shows a placeholder when absent', () => {
    const local = new Date(2026, 10, 29, 9, 5, 0);
    expect({
      present: formatLocalClock(local.toISOString()),
      absent: formatLocalClock(null),
    }).toEqual({ present: '09:05', absent: '--:--' });
  });
});

describe('formatConsoleOfflineSubmitLabel', () => {
  it.each([
    {
      name: 'includes a present title with an em dash separator',
      input: {
        itemNumber: 35360,
        itemTitle: 'Status task',
        message: 'Status → Done',
      },
      expected: '#35360 Status task — Status → Done',
    },
    {
      name: 'keeps the current format when the title is null',
      input: { itemNumber: 35360, itemTitle: null, message: 'Status → Done' },
      expected: '#35360 Status → Done',
    },
    {
      name: 'keeps the current format when the title is empty',
      input: { itemNumber: 35360, itemTitle: '', message: 'Status → Done' },
      expected: '#35360 Status → Done',
    },
    {
      name: 'does not duplicate the create-task title',
      input: {
        itemNumber: 0,
        itemTitle: null,
        message: 'Create task: New task',
      },
      expected: '#0 Create task: New task',
    },
  ])('returns the expected label when it $name', ({ input, expected }) => {
    expect(formatConsoleOfflineSubmitLabel(input)).toBe(expected);
  });
});

describe('ConsoleOfflineSubmitBar', () => {
  it.each<[string, string | null, string]>([
    [
      'the displayed snapshot time in the local clock',
      new Date(2026, 10, 29, 12, 47).toISOString(),
      '⚡ Offline · data 12:47 · next check 13:51',
    ],
    [
      'a placeholder when no snapshot time is available',
      null,
      '⚡ Offline · data --:-- · next check 13:51',
    ],
  ])('shows %s as the data time', (_name, dataGeneratedAt, expected) => {
    const { container } = render(
      <ConsoleOfflineSubmitBar
        {...baseProps({
          isOnline: false,
          dataGeneratedAt,
          nextCheckAt: new Date(2026, 10, 29, 13, 51).toISOString(),
        })}
      />,
    );
    expect(container.textContent).toBe(expected);
  });

  it('renders nothing when online with nothing queued or failed', () => {
    const { container } = render(<ConsoleOfflineSubmitBar {...baseProps()} />);
    expect(container.innerHTML).toBe('');
  });

  it('shows the offline line with the data and next check times and no queued count when empty', () => {
    const { container } = render(
      <ConsoleOfflineSubmitBar
        {...baseProps({
          isOnline: false,
          dataGeneratedAt: new Date(2026, 10, 29, 13, 42).toISOString(),
          nextCheckAt: new Date(2026, 10, 29, 13, 51).toISOString(),
        })}
      />,
    );
    expect(container.textContent).toBe(
      '⚡ Offline · data 13:42 · next check 13:51',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the queued count as an expandable control and lists the queue in send order when expanded', () => {
    const onDiscard = jest.fn();
    render(
      <ConsoleOfflineSubmitBar
        {...baseProps({
          isOnline: false,
          dataGeneratedAt: new Date(2026, 10, 29, 13, 42).toISOString(),
          nextCheckAt: new Date(2026, 10, 29, 13, 51).toISOString(),
          queued: queuedItems,
          onDiscard,
        })}
      />,
    );
    const toggle = screen.getByRole('button', { name: /queued/ });
    expect(toggle.textContent).toContain('2 queued');
    expect(screen.queryByText('#35360 Status → Done')).toBeNull();

    fireEvent.click(toggle);
    const rows = screen.getAllByRole('listitem').map((row) => row.textContent);
    expect(rows).toEqual(['#35360 Status → Done✕', '#35356 comment "ok"✕']);

    fireEvent.click(
      screen.getByRole('button', { name: 'Discard #35356 comment "ok"' }),
    );
    expect(onDiscard).toHaveBeenCalledWith('b');
  });

  it('shows the back-online progress line while sending and the count of sent items', () => {
    const { container } = render(
      <ConsoleOfflineSubmitBar
        {...baseProps({ queued: queuedItems, flush: { sent: 1, total: 3 } })}
      />,
    );
    expect(container.textContent).toBe('↻ Back online · sending 2 / 3');
  });

  it('shows a neutral sending line, not the back-online line, for held actions sent from a previous page load', () => {
    const { container } = render(
      <ConsoleOfflineSubmitBar
        {...baseProps({
          queued: queuedItems,
          flush: { sent: 0, total: 2, kind: 'previousLoad' },
        })}
      />,
    );
    expect(container.textContent).toBe('Sending held actions · 1 / 2');
  });

  it('shows the failed count, and when expanded each failed item with its reason, retry, and discard', () => {
    const onRetry = jest.fn();
    const onDiscard = jest.fn();
    render(
      <ConsoleOfflineSubmitBar
        {...baseProps({ failed: failedItems, onRetry, onDiscard })}
      />,
    );
    const toggle = screen.getByRole('button', { name: /not sent/ });
    expect(toggle.textContent).toContain('⚠ 1 not sent');

    fireEvent.click(toggle);
    expect(screen.getByText('422 Validation Failed')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry #35356 comment "ok"' }),
    );
    expect(onRetry).toHaveBeenCalledWith('c');
    fireEvent.click(
      screen.getByRole('button', { name: 'Discard #35356 comment "ok"' }),
    );
    expect(onDiscard).toHaveBeenCalledWith('c');
  });

  it('calls onRetryAll once from the collapsed failed bar, without expanding the list', () => {
    const onRetryAll = jest.fn();
    render(
      <ConsoleOfflineSubmitBar
        {...baseProps({ failed: failedItems, onRetryAll })}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry all' }));
    expect(onRetryAll).toHaveBeenCalledTimes(1);
  });

  it('calls onRetryAll once from the expanded failed list, which carries the action at narrow widths', () => {
    const onRetryAll = jest.fn();
    render(
      <ConsoleOfflineSubmitBar
        {...baseProps({ failed: failedItems, onRetryAll })}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /not sent/ }));
    const list = screen.getByRole('list');
    fireEvent.click(within(list).getByRole('button', { name: 'Retry all' }));
    expect(onRetryAll).toHaveBeenCalledTimes(1);
  });
});
