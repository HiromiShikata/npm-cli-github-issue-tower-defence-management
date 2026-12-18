import { act, render } from '@testing-library/react';
import { formatSnapshotAge } from '../../logic/relativeTime';
import { ConsoleSnapshotAge } from './ConsoleSnapshotAge';

describe('ConsoleSnapshotAge', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('updates the snapshot age once per second', () => {
    const iso = '2026-06-19T11:59:59.000Z';
    jest.useFakeTimers({ now: Date.parse('2026-06-19T12:00:00.000Z') });
    const rendered = render(<ConsoleSnapshotAge iso={iso} />);

    act(() => {
      jest.advanceTimersByTime(1000);
    });

    expect(rendered.container.textContent).toBe(
      formatSnapshotAge(iso, Date.now()),
    );
  });
});
