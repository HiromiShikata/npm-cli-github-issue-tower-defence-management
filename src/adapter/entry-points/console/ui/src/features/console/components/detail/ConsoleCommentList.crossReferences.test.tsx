import { fireEvent, render } from '@testing-library/react';
import type { ConsoleCrossReference } from '../../logic/types';
import { ConsoleCommentList } from './ConsoleCommentList';

const comments = [
  {
    id: 1,
    author: 'first-user',
    body: 'First comment body.',
    createdAt: '2026-01-01T00:01:00.000Z',
  },
  {
    id: 2,
    author: 'second-user',
    body: 'Second comment body.',
    createdAt: '2026-01-01T00:02:00.000Z',
  },
];

const reference = (
  number: number,
  referencedAt: string,
): ConsoleCrossReference => ({
  referencedAt,
  source: {
    kind: 'issue',
    repositoryNameWithOwner: 'owner/example-repo',
    number,
    title: `Linked issue ${number}`,
    state: 'open',
    stateReason: null,
    url: `https://github.com/owner/example-repo/issues/${number}`,
  },
});

const renderList = (crossReferences: ConsoleCrossReference[]) =>
  render(
    <ConsoleCommentList
      comments={comments}
      isLoading={false}
      error={null}
      now={Date.parse('2026-01-03T00:00:00.000Z')}
      issueUrl="https://github.com/owner/example-repo/issues/1"
      crossReferences={crossReferences}
    />,
  );

describe('ConsoleCommentList cross references', () => {
  it('shows no link information for a collapsed card and the list only in the expanded card', () => {
    const { container, getByText, queryByText } = renderList([
      reference(10, '2026-01-01T00:00:30.000Z'),
      reference(11, '2026-01-01T00:01:30.000Z'),
      reference(12, '2026-01-01T00:09:00.000Z'),
    ]);

    expect(queryByText('Linked issue 10')).toBeNull();
    expect(queryByText('Linked issue 11')).toBeNull();
    expect(
      container.querySelectorAll('.console-cross-reference-list'),
    ).toHaveLength(1);
    expect(getByText('Linked issue 12')).toBeTruthy();
  });

  it('shows the references between comments on the earlier card when it is expanded', () => {
    const { container, getByText, queryByText } = renderList([
      reference(11, '2026-01-01T00:01:30.000Z'),
    ]);

    expect(queryByText('Linked issue 11')).toBeNull();
    fireEvent.click(getByText('first-user'));

    const lists = container.querySelectorAll('.console-cross-reference-list');
    expect(lists).toHaveLength(1);
    expect(lists[0]?.textContent).toContain('Linked issue 11');
  });

  it('renders the list above the comment text inside the expanded card', () => {
    const { container } = renderList([
      reference(12, '2026-01-01T00:09:00.000Z'),
    ]);

    const expanded = container.querySelector('.console-comment-body-expanded');
    const list = expanded?.querySelector('.console-cross-reference-list');
    const markdownText = expanded?.textContent ?? '';
    expect(list).not.toBeNull();
    expect(markdownText.indexOf('Linked issue 12')).toBeLessThan(
      markdownText.indexOf('Second comment body.'),
    );
  });
});
