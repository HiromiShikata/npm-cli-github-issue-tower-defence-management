import { fireEvent, render } from '@testing-library/react';
import { consoleListItemsFixture } from '../../testing/fixtures';
import { ConsoleItemSummary } from './ConsoleItemSummary';

jest.mock('../../lib/consoleItemDetailPrefetch', () => ({
  ...jest.requireActual('../../lib/consoleItemDetailPrefetch'),
  pauseConsoleItemDetailPrefetchForRow: jest.fn(),
  resumeConsoleItemDetailPrefetchForRow: jest.fn(),
  warmStoredConsoleItemVideos: jest.fn(async () => {}),
}));

const prefetchMock = jest.requireMock(
  '../../lib/consoleItemDetailPrefetch',
) as {
  pauseConsoleItemDetailPrefetchForRow: jest.Mock;
  resumeConsoleItemDetailPrefetchForRow: jest.Mock;
  warmStoredConsoleItemVideos: jest.Mock;
};

describe('ConsoleItemSummary media prefetch events', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('pauses on pointer entry and resumes on pointer leaving or cancellation', () => {
    const { getByRole } = render(
      <ConsoleItemSummary
        item={consoleListItemsFixture[0]}
        isActive={false}
        onSelect={() => {}}
      />,
    );
    const row = getByRole('button');

    fireEvent.mouseEnter(row);
    fireEvent.mouseLeave(row);
    fireEvent.pointerDown(row);
    fireEvent.pointerCancel(row);

    expect(prefetchMock.warmStoredConsoleItemVideos).toHaveBeenCalledTimes(2);
    expect(
      prefetchMock.pauseConsoleItemDetailPrefetchForRow,
    ).toHaveBeenCalledTimes(2);
    expect(
      prefetchMock.resumeConsoleItemDetailPrefetchForRow,
    ).toHaveBeenCalledTimes(2);
  });
});
