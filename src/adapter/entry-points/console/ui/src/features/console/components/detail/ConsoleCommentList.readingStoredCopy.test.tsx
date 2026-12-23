import { render } from '@testing-library/react';
import { ConsoleCommentList } from './ConsoleCommentList';

const now = Date.parse('2026-06-19T12:00:00.000Z');

type ReadingStoredCopyCase = {
  description: string;
  isLoading: boolean;
  isReadingStoredCopy: boolean | undefined;
  expectedLoadingText: boolean;
  expectedPlaceholder: boolean;
};

const cases: ReadingStoredCopyCase[] = [
  {
    description: 'loading while the stored copy is being read',
    isLoading: true,
    isReadingStoredCopy: true,
    expectedLoadingText: false,
    expectedPlaceholder: true,
  },
  {
    description: 'loading with no stored copy read in progress',
    isLoading: true,
    isReadingStoredCopy: false,
    expectedLoadingText: true,
    expectedPlaceholder: false,
  },
  {
    description: 'loading with the stored copy flag omitted',
    isLoading: true,
    isReadingStoredCopy: undefined,
    expectedLoadingText: true,
    expectedPlaceholder: false,
  },
];

describe('ConsoleCommentList stored copy read state', () => {
  it.each(cases)(
    'renders the loading text and the placeholder as expected when $description',
    ({
      isLoading,
      isReadingStoredCopy,
      expectedLoadingText,
      expectedPlaceholder,
    }) => {
      const { container, queryByText } = render(
        <ConsoleCommentList
          comments={[]}
          isLoading={isLoading}
          isReadingStoredCopy={isReadingStoredCopy}
          error={null}
          now={now}
        />,
      );

      expect(queryByText('Loading comments...') !== null).toBe(
        expectedLoadingText,
      );
      expect(
        container.querySelector('.console-comment-reading-stored-copy') !==
          null,
      ).toBe(expectedPlaceholder);
      expect(queryByText('No comments.')).toBeNull();
      expect(queryByText('Not loaded.')).toBeNull();
    },
  );

  it('still renders the comments and the empty text when not loading, whatever the stored copy flag says', () => {
    const comment = {
      id: 1,
      author: 'agent',
      body: 'Shown comment',
      createdAt: '2026-06-17T10:00:00.000Z',
    };
    const withComments = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        isReadingStoredCopy={true}
        error={null}
        now={now}
      />,
    );
    expect(withComments.getByText('Shown comment')).toBeInTheDocument();
    withComments.unmount();

    const empty = render(
      <ConsoleCommentList
        comments={[]}
        isLoading={false}
        isReadingStoredCopy={false}
        error={null}
        now={now}
      />,
    );
    expect(empty.getByText('No comments.')).toBeInTheDocument();
  });

  it('still renders the error text when an error is given while the stored copy is being read', () => {
    const { getByText, container } = render(
      <ConsoleCommentList
        comments={[]}
        isLoading={true}
        isReadingStoredCopy={true}
        error="boom"
        now={now}
      />,
    );

    expect(getByText('Not loaded. Fetch failed.')).toHaveAttribute(
      'title',
      'boom',
    );
    expect(
      container.querySelector('.console-comment-reading-stored-copy'),
    ).toBeNull();
  });
});
