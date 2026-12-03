import { fireEvent, render } from '@testing-library/react';
import type { ConsoleComment } from '../../logic/types';
import { ConsoleCommentList } from './ConsoleCommentList';

const now = Date.parse('2026-06-19T12:00:00.000Z');

const buildComments = (count: number): ConsoleComment[] =>
  Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    author: 'agent',
    body: `marker-${index + 1}\nbody line ${index + 1}`,
    createdAt: new Date(Date.UTC(2026, 5, 1, 0, index)).toISOString(),
  }));

const renderList = (
  count: number,
  oldestCount?: number,
  latestCount?: number,
) =>
  render(
    <ConsoleCommentList
      comments={buildComments(count)}
      isLoading={false}
      error={null}
      now={now}
      oldestCount={oldestCount}
      latestCount={latestCount}
    />,
  );

const renderedMarkers = (container: HTMLElement): number[] =>
  Array.from(container.querySelectorAll('.console-comment')).map((article) => {
    const match = /marker-(\d+)/.exec(article.textContent ?? '');
    return match ? Number(match[1]) : -1;
  });

describe('ConsoleCommentList oldest and latest folding', () => {
  it.each([
    {
      count: 0,
      oldest: 2,
      latest: 2,
      expectedMarkers: [],
      expectButton: false,
    },
    {
      count: 1,
      oldest: 2,
      latest: 2,
      expectedMarkers: [1],
      expectButton: false,
    },
    {
      count: 4,
      oldest: 2,
      latest: 2,
      expectedMarkers: [1, 2, 3, 4],
      expectButton: false,
    },
    {
      count: 5,
      oldest: 2,
      latest: 2,
      expectedMarkers: [1, 2, 4, 5],
      expectButton: true,
    },
    {
      count: 12,
      oldest: 2,
      latest: 2,
      expectedMarkers: [1, 2, 11, 12],
      expectButton: true,
    },
    {
      count: 6,
      oldest: 1,
      latest: 3,
      expectedMarkers: [1, 4, 5, 6],
      expectButton: true,
    },
    { count: 3, oldest: 0, latest: 0, expectedMarkers: [], expectButton: true },
    {
      count: 3,
      oldest: 3,
      latest: 0,
      expectedMarkers: [1, 2, 3],
      expectButton: false,
    },
    {
      count: 4,
      oldest: 0,
      latest: 3,
      expectedMarkers: [2, 3, 4],
      expectButton: true,
    },
  ])(
    'with $count comments and oldest=$oldest latest=$latest shows $expectedMarkers and button=$expectButton',
    ({ count, oldest, latest, expectedMarkers, expectButton }) => {
      const { container, queryByRole } = renderList(count, oldest, latest);
      expect(renderedMarkers(container)).toEqual(expectedMarkers);
      const button = container.querySelector('.console-comment-show-all');
      expect(button !== null).toBe(expectButton);
      if (expectButton) {
        expect(
          queryByRole('button', { name: `Show all ${count}` }),
        ).not.toBeNull();
      }
    },
  );

  it('uses 2 oldest and 2 latest when no counts are passed', () => {
    const { container } = render(
      <ConsoleCommentList
        comments={buildComments(10)}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    expect(renderedMarkers(container)).toEqual([1, 2, 9, 10]);
  });

  it('renders the Show all button inside the fold frame between oldest and latest rows', () => {
    const { container } = renderList(6, 2, 2);
    const list = container.querySelector('.console-comment-list');
    const children = Array.from(list?.children ?? []).map(
      (el) => el.className.split(' ')[0],
    );
    expect(children).toEqual([
      'console-comment',
      'console-comment',
      'console-comment-fold',
      'console-comment',
      'console-comment',
    ]);
    expect(
      container.querySelector(
        '.console-comment-fold .console-comment-show-all',
      ),
    ).not.toBeNull();
  });

  it('reveals every comment in order when Show all is clicked', () => {
    const { container, getByRole } = renderList(6, 2, 2);
    fireEvent.click(getByRole('button', { name: 'Show all 6' }));
    expect(renderedMarkers(container)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(container.querySelector('.console-comment-show-all')).toBeNull();
    expect(
      container.querySelectorAll('.console-comment-body-expanded').length,
    ).toBe(6);
  });

  it('expands an individual rendered comment in the folded list without revealing the middle', () => {
    const { container } = renderList(6, 2, 2);
    fireEvent.click(
      container.querySelectorAll('.console-comment-toggle')[0] as HTMLElement,
    );
    expect(renderedMarkers(container)).toEqual([1, 2, 5, 6]);
    expect(container.querySelector('.console-comment-show-all')).not.toBeNull();
  });
});
