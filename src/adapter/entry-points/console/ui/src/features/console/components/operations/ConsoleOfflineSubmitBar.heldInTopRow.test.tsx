import { fireEvent, render, screen } from '@testing-library/react';
import {
  ConsoleOfflineSubmitBar,
  type ConsoleOfflineSubmitBarProps,
} from './ConsoleOfflineSubmitBar';

const queuedItems = [
  { id: 'queued-1', label: 'Queued action one', reason: null },
];

const baseProps = (
  overrides: Partial<ConsoleOfflineSubmitBarProps> = {},
): ConsoleOfflineSubmitBarProps => ({
  isOnline: true,
  dataGeneratedAt: '2026-11-29T04:42:00.000Z',
  nextCheckAt: '2026-11-29T04:51:00.000Z',
  queued: queuedItems,
  failed: [],
  flush: null,
  onRetry: () => undefined,
  onRetryAll: () => undefined,
  onDiscard: () => undefined,
  ...overrides,
});

describe('ConsoleOfflineSubmitBar held state in the top row', () => {
  it.each([
    [1, 'Held · 1 queued ▸'],
    [3, 'Held · 3 queued ▸'],
  ])(
    'renders the held summary for %i queued items as %s',
    (queuedCount, expectedText) => {
      const queued = Array.from({ length: queuedCount }, (_, index) => ({
        id: `queued-${index}`,
        label: `Queued action ${index}`,
        reason: null,
      }));
      const { container } = render(
        <ConsoleOfflineSubmitBar {...baseProps({ queued })} />,
      );
      expect(
        container.querySelector('[data-state="held"]'),
      ).not.toBeNull();
      expect(screen.getByRole('button', { name: expectedText })).not.toBeNull();
    },
  );

  it('expands the queued list on click and collapses it on the next click', () => {
    render(<ConsoleOfflineSubmitBar {...baseProps()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Held · 1 queued ▸' }));
    expect(screen.getByText('Queued action one')).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'Held · 1 queued ▾' }),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Held · 1 queued ▾' }));
    expect(screen.queryByText('Queued action one')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Held · 1 queued ▸' }),
    ).not.toBeNull();
  });

  it('calls onDiscard with the queued item id when its discard action is clicked', () => {
    const onDiscard = jest.fn();
    render(<ConsoleOfflineSubmitBar {...baseProps({ onDiscard })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Held · 1 queued ▸' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Discard Queued action one' }),
    );

    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(onDiscard).toHaveBeenCalledWith('queued-1');
  });
});
