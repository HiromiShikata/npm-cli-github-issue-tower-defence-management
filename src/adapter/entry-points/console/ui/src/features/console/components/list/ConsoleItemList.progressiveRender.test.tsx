import { render, waitFor } from '@testing-library/react';
import type { ConsoleListRow } from '../../logic/grouping';
import type { ConsoleListItem } from '../../logic/types';
import {
  consoleAgentOptionsFixture,
  consoleListItemsFixture,
  consoleStatusOptionsFixture,
  consoleStoryColorsFixture,
} from '../../testing/fixtures';
import { ConsoleItemList } from './ConsoleItemList';
import { ConsoleQueuedList } from './ConsoleQueuedList';

const createRows = (rowCount: number): ConsoleListRow[] =>
  Array.from({ length: rowCount }, (_, index) => {
    const item: ConsoleListItem = {
      ...consoleListItemsFixture[0],
      itemId: `progressive-item-${index}`,
      projectItemId: `progressive-project-item-${index}`,
      title: `Progressive row ${index + 1}`,
    };
    return { kind: 'item', item };
  });

const allRows = createRows(24);
const shortRows = createRows(8);

const createItemList = (rows: ConsoleListRow[], isLoading = false) => (
  <ConsoleItemList
    rows={rows}
    storyColors={consoleStoryColorsFixture}
    activeItemId={null}
    now={Date.parse('2026-06-19T12:00:00.000Z')}
    isLoading={isLoading}
    error={null}
    onSelectItem={() => {}}
  />
);

const createQueuedList = (rows: ConsoleListRow[], isLoading = false) => (
  <ConsoleQueuedList
    rows={rows}
    storyColors={consoleStoryColorsFixture}
    statusOptions={consoleStatusOptionsFixture}
    agentOptions={consoleAgentOptionsFixture}
    activeItemId={null}
    isLoading={isLoading}
    error={null}
    onSelectItem={() => {}}
  />
);

const renderItemList = (rows: ConsoleListRow[], isLoading = false) =>
  render(createItemList(rows, isLoading));

const renderQueuedList = (rows: ConsoleListRow[], isLoading = false) =>
  render(createQueuedList(rows, isLoading));

const getRowTitles = (container: HTMLElement, rowClassName: string): string[] =>
  Array.from(container.querySelectorAll(`.${rowClassName}`)).map(
    (row) =>
      row.querySelector('.console-item-title, .console-queued-item-title')
        ?.textContent ?? '',
  );

describe.each([
  ['ConsoleItemList', renderItemList, 'console-list-row'],
  [
    'ConsoleQueuedList',
    renderQueuedList,
    'console-queued-list-row-content-visibility',
  ],
] as const)('%s progressive rendering', (_, renderList, rowClassName) => {
  it('commits only the leading rows first and then renders every row in order', async () => {
    const { container } = renderList(allRows);
    const firstPaintRows = getRowTitles(container, rowClassName);

    expect(firstPaintRows.length).toBeGreaterThanOrEqual(10);
    expect(firstPaintRows.length).toBeLessThanOrEqual(20);
    expect(firstPaintRows).toEqual(
      allRows
        .slice(0, firstPaintRows.length)
        .map((row) => (row.kind === 'item' ? row.item.title : '')),
    );

    await waitFor(() => {
      expect(getRowTitles(container, rowClassName)).toEqual(
        allRows.map((row) => (row.kind === 'item' ? row.item.title : '')),
      );
    });
  });

  it('progressively renders rows received after the loading state', async () => {
    const { container, rerender } = renderList([], true);
    rerender(
      renderList === renderItemList
        ? createItemList(allRows)
        : createQueuedList(allRows),
    );
    const firstPaintRows = getRowTitles(container, rowClassName);

    expect(firstPaintRows.length).toBeGreaterThanOrEqual(10);
    expect(firstPaintRows.length).toBeLessThanOrEqual(20);
    expect(firstPaintRows).toEqual(
      allRows
        .slice(0, firstPaintRows.length)
        .map((row) => (row.kind === 'item' ? row.item.title : '')),
    );

    await waitFor(() => {
      expect(getRowTitles(container, rowClassName)).toEqual(
        allRows.map((row) => (row.kind === 'item' ? row.item.title : '')),
      );
    });
  });

  it('renders ten or fewer rows at once and keeps later updates complete', async () => {
    const { container, rerender } = renderList(shortRows);
    expect(getRowTitles(container, rowClassName)).toEqual(
      shortRows.map((row) => (row.kind === 'item' ? row.item.title : '')),
    );

    rerender(
      renderList === renderItemList
        ? createItemList(allRows)
        : createQueuedList(allRows),
    );
    expect(getRowTitles(container, rowClassName)).toEqual(
      allRows.map((row) => (row.kind === 'item' ? row.item.title : '')),
    );
  });
});
