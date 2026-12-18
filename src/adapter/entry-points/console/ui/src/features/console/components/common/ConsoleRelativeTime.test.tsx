import { act, render } from '@testing-library/react';
import * as colors from '../../logic/colors';
import { buildConsoleListRows } from '../../logic/grouping';
import { formatRelativeTime } from '../../logic/relativeTime';
import {
  consoleListItemsFixture,
  consoleStoryColorsFixture,
} from '../../testing/fixtures';
import { ConsoleItemList } from '../list/ConsoleItemList';
import { ConsoleRelativeTime } from './ConsoleRelativeTime';

describe('ConsoleRelativeTime', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each([
    {
      label: 'crosses the first minute boundary',
      createdAt: '2026-06-19T11:59:15.500Z',
      start: Date.parse('2026-06-19T12:00:00.000Z'),
      ticks: 1,
    },
    {
      label: 'crosses the two-minute rounding boundary',
      createdAt: '2026-06-19T11:58:30.500Z',
      start: Date.parse('2026-06-19T12:00:00.000Z'),
      ticks: 1,
    },
  ])(
    '$label after the formatted value changes',
    ({ createdAt, start, ticks }) => {
      jest.useFakeTimers({ now: start });
      const rendered = render(<ConsoleRelativeTime iso={createdAt} />);
      const initial = rendered.container.textContent;

      act(() => {
        jest.advanceTimersByTime(ticks * 1000);
      });

      expect(rendered.container.textContent).toBe(
        formatRelativeTime(createdAt, Date.now()),
      );
      expect(rendered.container.textContent).not.toBe(initial);
    },
  );

  it('shares one interval across many labels and clears it after the last label unmounts', () => {
    jest.useFakeTimers({ now: Date.parse('2026-06-19T12:00:00.000Z') });
    const setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
    const clearIntervalSpy = jest.spyOn(globalThis, 'clearInterval');
    const rendered = render(
      <>
        <ConsoleRelativeTime iso="2026-06-19T11:59:00.000Z" />
        <ConsoleRelativeTime iso="2026-06-19T11:58:00.000Z" />
        <ConsoleRelativeTime iso="2026-06-19T11:57:00.000Z" />
      </>,
    );

    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    rendered.unmount();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
  });

  it('does not re-render a status row when only the clock label ticks', () => {
    jest.useFakeTimers({ now: Date.parse('2026-06-19T12:00:00.000Z') });
    const badgeStyleSpy = jest.spyOn(colors, 'badgeStyle');
    const rows = buildConsoleListRows(consoleListItemsFixture, {}, []);
    const rendered = render(
      <>
        <ConsoleItemList
          rows={rows}
          storyColors={consoleStoryColorsFixture}
          activeItemId={null}
          isLoading={false}
          error={null}
          onSelectItem={() => {}}
        />
        <span data-testid="clock-label">
          <ConsoleRelativeTime iso="2026-06-19T11:59:00.000Z" />
        </span>
      </>,
    );
    const callsBeforeTick = badgeStyleSpy.mock.calls.length;

    act(() => {
      jest.advanceTimersByTime(1000);
    });

    expect(badgeStyleSpy.mock.calls.length).toBe(callsBeforeTick);
    expect(rendered.getByTestId('clock-label')).toBeInTheDocument();
  });
});
