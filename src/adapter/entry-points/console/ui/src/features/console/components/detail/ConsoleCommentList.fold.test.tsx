import { fireEvent, render } from '@testing-library/react';
import {
  clearAllCommentExpandedStates,
  saveCommentExpandedKeys,
} from '../../logic/commentExpandedStorage';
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

const expandedMarkers = (container: HTMLElement): number[] =>
  Array.from(container.querySelectorAll('.console-comment'))
    .filter((article) =>
      article.querySelector('.console-comment-body-expanded'),
    )
    .map((article) => {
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
          queryByRole('button', {
            name: `Show all ${count} comments`,
          }),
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

  it.each([
    {
      count: 12,
      oldest: 2,
      latest: 2,
      label: 'Show all 12 comments',
      expectedExpandedAfterPress: [12],
      expectedMarkersAfterPress: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    },
    {
      count: 6,
      oldest: 2,
      latest: 2,
      label: 'Show all 6 comments',
      expectedExpandedAfterPress: [6],
      expectedMarkersAfterPress: [1, 2, 3, 4, 5, 6],
    },
    {
      count: 9,
      oldest: 1,
      latest: 3,
      label: 'Show all 9 comments',
      expectedExpandedAfterPress: [9],
      expectedMarkersAfterPress: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    },
  ])(
    'with $count comments and oldest=$oldest latest=$latest reveals every hidden middle comment with one press of $label',
    ({
      count,
      oldest,
      latest,
      label,
      expectedExpandedAfterPress,
      expectedMarkersAfterPress,
    }) => {
      const { container, getByRole, queryByRole } = renderList(
        count,
        oldest,
        latest,
      );
      expect(queryByRole('button', { name: label })).not.toBeNull();
      fireEvent.click(getByRole('button', { name: label }));
      expect(renderedMarkers(container)).toEqual(expectedMarkersAfterPress);
      expect(expandedMarkers(container)).toEqual(expectedExpandedAfterPress);
      expect(
        queryByRole('button', { name: /^Show all \d+ comments$/ }),
      ).toBeNull();
      expect(container.querySelector('.console-comment-fold')).toBeNull();
    },
  );

  it('expands an individual rendered comment in the folded list without revealing the middle', () => {
    const { container } = renderList(6, 2, 2);
    fireEvent.click(
      container.querySelectorAll('.console-comment-toggle')[0] as HTMLElement,
    );
    expect(renderedMarkers(container)).toEqual([1, 2, 5, 6]);
    expect(container.querySelector('.console-comment-show-all')).not.toBeNull();
  });

  it('keeps a revealed middle comment visible when its body changes on rerender', () => {
    const { container, getByRole, rerender } = renderList(9, 2, 2);
    fireEvent.click(getByRole('button', { name: 'Show all 9 comments' }));
    expect(renderedMarkers(container)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const edited = buildComments(9).map((comment) =>
      comment.id === 6
        ? { ...comment, body: 'marker-6\nchecked item' }
        : comment,
    );
    rerender(
      <ConsoleCommentList
        comments={edited}
        isLoading={false}
        error={null}
        now={now}
        oldestCount={2}
        latestCount={2}
      />,
    );
    expect(renderedMarkers(container)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(container.querySelector('.console-comment-show-all')).toBeNull();
  });

  it('reveals comments independently when several share the placeholder id 0', () => {
    const comments = buildComments(9).map((comment) =>
      comment.id === 4 || comment.id === 6 ? { ...comment, id: 0 } : comment,
    );
    const { container, getByRole } = render(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now}
        oldestCount={2}
        latestCount={2}
      />,
    );
    fireEvent.click(getByRole('button', { name: 'Show all 9 comments' }));
    expect(renderedMarkers(container)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(container.querySelector('.console-comment-show-all')).toBeNull();
  });

  it('keeps an already-expanded oldest comment expanded while revealing more comments', () => {
    const { container, getByRole } = renderList(9, 2, 2);
    fireEvent.click(
      container.querySelectorAll('.console-comment-toggle')[0] as HTMLElement,
    );
    fireEvent.click(getByRole('button', { name: 'Show all 9 comments' }));
    expect(expandedMarkers(container)).toEqual([1, 9]);
    expect(container.querySelector('.console-comment-show-all')).toBeNull();
  });
});

describe('ConsoleCommentList revealed comment cards', () => {
  it('reveals every hidden card in one press, keeping them collapsed, leaving only the latest card expanded', () => {
    const { container, getByRole } = renderList(12, 2, 2);
    fireEvent.click(getByRole('button', { name: 'Show all 12 comments' }));
    expect(renderedMarkers(container)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    expect(expandedMarkers(container)).toEqual([12]);
  });

  it('expands only the revealed card whose header is clicked and collapses it on a second click', () => {
    const { container, getByRole } = renderList(12, 2, 2);
    fireEvent.click(getByRole('button', { name: 'Show all 12 comments' }));
    const revealedArticle = Array.from(
      container.querySelectorAll('.console-comment'),
    ).find((article) => /marker-8\b/.test(article.textContent ?? ''));
    const header = revealedArticle?.querySelector('.console-comment-toggle');
    if (!header) throw new Error('revealed card header not found');
    fireEvent.click(header);
    expect(expandedMarkers(container)).toEqual([8, 12]);
    fireEvent.click(header);
    expect(expandedMarkers(container)).toEqual([12]);
  });

  it('keeps the revealed cards visible after the expanded-state clearing paths run and the list refetches', () => {
    const comments = buildComments(12);
    const listProps = {
      error: null,
      now,
      persistenceKey: 'https://github.com/example/repo/issues/1',
    };
    const { container, getByRole, rerender } = render(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        {...listProps}
      />,
    );
    fireEvent.click(getByRole('button', { name: 'Show all 12 comments' }));
    const revealedBefore = renderedMarkers(container);
    clearAllCommentExpandedStates();
    rerender(
      <ConsoleCommentList comments={comments} isLoading {...listProps} />,
    );
    rerender(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        {...listProps}
      />,
    );
    expect(renderedMarkers(container)).toEqual(revealedBefore);
    expect(expandedMarkers(container)).toEqual([12]);
  });
  it('collapses a revealed card even when the item already stores its expanded key', () => {
    clearAllCommentExpandedStates();
    const persistenceKey = 'https://github.com/example/repo/issues/2';
    const [hiddenComment] = buildComments(12).slice(7, 8);
    saveCommentExpandedKeys(
      persistenceKey,
      new Set([
        `${hiddenComment.author}:${hiddenComment.createdAt}:${hiddenComment.body}`,
      ]),
    );
    const { container, getByRole } = render(
      <ConsoleCommentList
        comments={buildComments(12)}
        isLoading={false}
        error={null}
        now={now}
        oldestCount={2}
        latestCount={2}
        persistenceKey={persistenceKey}
      />,
    );
    fireEvent.click(getByRole('button', { name: 'Show all 12 comments' }));
    expect(renderedMarkers(container)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    expect(expandedMarkers(container)).toEqual([12]);
  });
});
