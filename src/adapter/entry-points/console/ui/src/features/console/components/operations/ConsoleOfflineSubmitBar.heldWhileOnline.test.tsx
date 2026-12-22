import { fireEvent, render, screen } from '@testing-library/react';
import {
  ConsoleOfflineSubmitBar,
  type ConsoleOfflineSubmitBarProps,
  resolveConsoleOfflineSubmitBarState,
} from './ConsoleOfflineSubmitBar';

const queuedItems = [
  { id: 'queued-1', label: 'Queued action one', reason: null },
  { id: 'queued-2', label: 'Queued action two', reason: null },
];

const failedItems = [
  { id: 'failed-1', label: 'Failed action', reason: 'network' },
];

const baseProps = (
  overrides: Partial<ConsoleOfflineSubmitBarProps> = {},
): ConsoleOfflineSubmitBarProps => ({
  isOnline: true,
  dataGeneratedAt: '2026-11-29T04:42:00.000Z',
  nextCheckAt: '2026-11-29T04:51:00.000Z',
  queued: [],
  failed: [],
  flush: null,
  onRetry: () => undefined,
  onRetryAll: () => undefined,
  onDiscard: () => undefined,
  ...overrides,
});

describe('ConsoleOfflineSubmitBar held action state pinning', () => {
  it('keeps the offline summary and offline resolver state with queued actions', () => {
    const props = baseProps({ isOnline: false, queued: queuedItems });
    const { container } = render(<ConsoleOfflineSubmitBar {...props} />);

    expect(resolveConsoleOfflineSubmitBarState(props)).toBe('offline');
    expect(container.textContent).toBe(
      '⚡ Offline · data 04:42 · next check 04:51 · 2 queued ▸',
    );
  });

  it('keeps failed precedence with failed and queued actions online', () => {
    const props = baseProps({ failed: failedItems, queued: queuedItems });
    const { container } = render(<ConsoleOfflineSubmitBar {...props} />);

    expect(resolveConsoleOfflineSubmitBarState(props)).toBe('failed');
    expect(container.querySelector('[data-state="failed"]')).not.toBeNull();
    expect(container.textContent).toContain('⚠ 1 not sent ▸');
  });

  it('keeps flushing precedence with queued actions online', () => {
    const props = baseProps({
      queued: queuedItems,
      flush: { sent: 1, total: 3 },
    });

    expect(resolveConsoleOfflineSubmitBarState(props)).toBe('flushing');
  });
});

describe('ConsoleOfflineSubmitBar held actions while online', () => {
  it.each([
    { queuedCount: 1, expected: 'held' },
    { queuedCount: 2, expected: 'held' },
    { queuedCount: 3, expected: 'held' },
  ])(
    'resolves online with $queuedCount queued actions to $expected',
    ({ queuedCount, expected }) => {
      const queued = Array.from({ length: queuedCount }, (_, index) => ({
        id: `queued-${index + 1}`,
        label: `Queued action ${index + 1}`,
        reason: null,
      }));

      expect(
        resolveConsoleOfflineSubmitBarState({
          isOnline: true,
          queued,
          failed: [],
          flush: null,
        }),
      ).toBe(expected);
    },
  );

  it('shows and expands the online held queue with discard actions', () => {
    const onDiscard = jest.fn();
    const { container } = render(
      <ConsoleOfflineSubmitBar
        {...baseProps({ queued: queuedItems, onDiscard })}
      />,
    );

    expect(container.querySelector('[data-state="held"]')).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'Held · 2 queued ▸' }),
    ).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/Offline/);
    expect(container.textContent).not.toMatch(/data /);

    fireEvent.click(screen.getByRole('button', { name: 'Held · 2 queued ▸' }));
    expect(
      screen.getByRole('button', { name: 'Held · 2 queued ▾' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual(
      ['Queued action one✕', 'Queued action two✕'],
    );
    expect(
      screen.getByRole('button', { name: 'Discard Queued action one' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Discard Queued action two' }),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: 'Discard Queued action two' }),
    );
    expect(onDiscard).toHaveBeenCalledWith('queued-2');
  });

  it('shows the held count for one online queued action', () => {
    render(
      <ConsoleOfflineSubmitBar
        {...baseProps({ queued: [queuedItems[0]] })}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'Held · 1 queued ▸' }),
    ).toBeInTheDocument();
  });
});
