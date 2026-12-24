import {
  act,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react';
import { useLayoutEffect, useRef } from 'react';
import { ConsoleCommentList } from './ConsoleCommentList';

const now = Date.parse('2026-06-19T12:00:00.000Z');

const LayoutObservationParent = ({
  comment,
  observations,
}: {
  comment: {
    id: number;
    author: string;
    body: string;
    createdAt: string;
  };
  observations: boolean[];
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    observations.push(
      containerRef.current?.querySelector('.console-comment-body-expanded') !==
        null,
    );
  }, [observations]);
  return (
    <div ref={containerRef}>
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
      />
    </div>
  );
};

describe('ConsoleCommentList', () => {
  it('has the latest comment expanded when the parent layout effect observes the first paint', () => {
    const comment = {
      id: 1,
      author: 'agent',
      body: 'Latest comment',
      createdAt: '2026-09-01T10:00:00.000Z',
    };
    const observations: boolean[] = [];

    render(
      <LayoutObservationParent
        comment={comment}
        observations={observations}
      />,
    );

    expect(observations).toEqual([true]);
  });

  it('auto-expands the latest comment on initial render', () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Latest comment\nSecond line',
      createdAt: '2026-06-17T10:00:00.000Z',
    };
    const { container } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    expect(
      container.querySelector('.console-comment-body-expanded'),
    ).not.toBeNull();
    expect(container.querySelector('.console-comment-body-preview')).toBeNull();
  });

  it('adds is-expanded class to the latest comment article on initial render', () => {
    const comment = {
      id: 1,
      author: 'agent',
      body: 'Content',
      createdAt: '2026-09-01T10:00:00.000Z',
    };
    const { container } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    const article = container.querySelector('.console-comment');
    expect(article?.classList.contains('is-expanded')).toBe(true);
  });

  it('shows first line of non-latest comments and full body of latest in summary mode', () => {
    const firstComment = {
      id: 1,
      author: 'reviewer',
      body: 'First line\nFirst detail',
      createdAt: '2026-06-17T08:00:00.000Z',
    };
    const latestComment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Latest line\nLatest detail',
      createdAt: '2026-06-17T10:00:00.000Z',
    };
    const { getByText, queryByText, container } = render(
      <ConsoleCommentList
        comments={[firstComment, latestComment]}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    expect(getByText('First line')).toBeInTheDocument();
    expect(queryByText('First detail')).toBeNull();
    const articles = container.querySelectorAll('.console-comment');
    const latestArticle = articles[articles.length - 1];
    expect(
      latestArticle.querySelector('.console-comment-body-expanded'),
    ).not.toBeNull();
    expect(
      latestArticle.querySelector('.console-comment-body-preview'),
    ).toBeNull();
    expect(container.querySelector('.console-comment-show-all')).toBeNull();
  });

  it('reveals the hidden middle comment as a collapsed card when Show all 5 comments is clicked', () => {
    const comments = Array.from({ length: 5 }, (_, index) => ({
      id: index + 1,
      author: 'reviewer',
      body: `Comment ${index + 1} summary\nComment ${index + 1} detail`,
      createdAt: `2026-06-17T0${index}:00:00.000Z`,
    }));
    const { getByText, queryByText, container } = render(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    const expandedBefore = container.querySelectorAll(
      '.console-comment-body-expanded',
    );
    expect(expandedBefore).toHaveLength(1);
    fireEvent.click(getByText('Show all 5 comments'));
    expect(queryByText('Show all 5 comments')).toBeNull();
    const articlesAfter = container.querySelectorAll('.console-comment');
    expect(articlesAfter).toHaveLength(5);
    expect(
      articlesAfter[0].querySelector('.console-comment-body-expanded'),
    ).toBeNull();
    expect(
      articlesAfter[2].querySelector('.console-comment-body-expanded'),
    ).toBeNull();
    expect(
      container.querySelectorAll('.console-comment-body-expanded'),
    ).toHaveLength(1);
  });

  it('expands and collapses a single non-latest comment card from its header', () => {
    const comments = [
      {
        id: 1,
        author: 'reviewer',
        body: 'First line\nFirst detail',
        createdAt: '2026-06-17T08:00:00.000Z',
      },
      {
        id: 2,
        author: 'HiromiShikata',
        body: 'Latest line\nLatest detail',
        createdAt: '2026-06-17T10:00:00.000Z',
      },
    ];
    const { container } = render(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    const firstArticle = container.querySelectorAll('.console-comment')[0];
    const firstHeader = firstArticle.querySelector('.console-comment-toggle');
    if (!firstHeader) throw new Error('toggle button not found');
    expect(
      firstArticle.querySelector('.console-comment-body-expanded'),
    ).toBeNull();
    fireEvent.click(firstHeader);
    expect(
      firstArticle.querySelector('.console-comment-body-expanded'),
    ).not.toBeNull();
    expect(
      container.querySelectorAll('.console-comment-body-expanded'),
    ).toHaveLength(2);
    fireEvent.click(firstHeader);
    expect(
      firstArticle.querySelector('.console-comment-body-expanded'),
    ).toBeNull();
    expect(
      container.querySelectorAll('.console-comment-body-expanded'),
    ).toHaveLength(1);
  });

  it('renders each comment as a single inline line without a separate header block', () => {
    const comment = {
      id: 1,
      author: 'reviewer',
      body: 'Hello from agent\nSecond line that should not appear',
      createdAt: '2026-06-17T08:00:00.000Z',
    };
    const { container } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    const article = container.querySelector('.console-comment');
    if (!article) throw new Error('article not found');
    const toggleBtn = article.querySelector('.console-comment-toggle');
    if (!toggleBtn) throw new Error('toggle button not found');
    fireEvent.click(toggleBtn);
    expect(container.querySelector('.console-markdown')).toBeNull();
    expect(container.querySelector('.console-comment-header')).toBeNull();
    const authorEl = article.querySelector('.console-comment-author');
    const bodyEl = article.querySelector('.console-comment-body-preview');
    expect(authorEl).not.toBeNull();
    expect(bodyEl).not.toBeNull();
    expect(article.contains(authorEl ?? null)).toBe(true);
    expect(article.contains(bodyEl ?? null)).toBe(true);
  });

  it('expands an individual comment when clicked in summary mode', () => {
    const multiLineComment = {
      id: 1,
      author: 'reviewer',
      body: 'First line summary.\n\nSecond paragraph detail.',
      createdAt: '2026-06-17T08:00:00.000Z',
    };
    const secondComment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Acknowledged.',
      createdAt: '2026-06-17T09:00:00.000Z',
    };
    const { container, getByText, queryByText } = render(
      <ConsoleCommentList
        comments={[multiLineComment, secondComment]}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    expect(queryByText('Second paragraph detail.')).toBeNull();
    const toggleBtns = container.querySelectorAll('.console-comment-toggle');
    fireEvent.click(toggleBtns[0]);
    expect(getByText('Second paragraph detail.')).toBeInTheDocument();
    expect(getByText('Acknowledged.')).toBeInTheDocument();
  });

  it('shows the loading state', () => {
    const { getByText } = render(
      <ConsoleCommentList comments={[]} isLoading error={null} now={now} />,
    );
    expect(getByText('Loading comments...')).toBeInTheDocument();
  });

  it('shows the empty state', () => {
    const { getByText } = render(
      <ConsoleCommentList
        comments={[]}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    expect(getByText('No comments.')).toBeInTheDocument();
  });

  it('reports a failed read as not loaded, leaving the alert to the detail', () => {
    const { getByText, queryByRole, queryByText } = render(
      <ConsoleCommentList
        comments={[]}
        isLoading={false}
        error="HTTP 500"
        now={now}
      />,
    );
    expect(getByText('Not loaded. Fetch failed.')).toHaveAttribute(
      'title',
      'HTTP 500',
    );
    expect(queryByText('No comments.')).toBeNull();
    expect(queryByRole('alert')).toBeNull();
  });

  it('renders an image from markdown in the comment body when the comment is expanded', () => {
    const imageUrl =
      'https://github.com/user-attachments/assets/1f363cda-b9e6-4e59-b3d6-6343a7fa4554';
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: `Screenshot attached:\n![Image](${imageUrl})`,
      createdAt: '2026-09-06T12:00:00.000Z',
    };
    const buildProxyUrl = (src: string) =>
      `/api/img?url=${encodeURIComponent(src)}`;
    const { container } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        buildImageProxyUrl={buildProxyUrl}
      />,
    );
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe(
      `/api/img?url=${encodeURIComponent(imageUrl)}`,
    );
    const toggleBtn = container.querySelector('.console-comment-toggle');
    if (!toggleBtn) throw new Error('toggle button not found');
    fireEvent.click(toggleBtn);
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows full comment body when the comment toggle is clicked', () => {
    const comment = {
      id: 1,
      author: 'agent',
      body: 'First line of body\nSecond line of body\nThird line',
      createdAt: '2026-09-01T10:00:00.000Z',
    };
    const { container } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    expect(
      container.querySelector('.console-comment-body-expanded'),
    ).not.toBeNull();
    expect(container.querySelector('.console-comment-body-preview')).toBeNull();
    const toggleBtn = container.querySelector('.console-comment-toggle');
    if (!toggleBtn) throw new Error('toggle button not found');
    fireEvent.click(toggleBtn);
    expect(
      container.querySelector('.console-comment-body-expanded'),
    ).toBeNull();
    expect(
      container.querySelector('.console-comment-body-preview'),
    ).not.toBeNull();
    expect(
      container.querySelector('.console-comment-body-preview')?.textContent,
    ).toBe('First line of body');
    fireEvent.click(toggleBtn);
    expect(
      container.querySelector('.console-comment-body-expanded'),
    ).not.toBeNull();
    expect(container.querySelector('.console-comment-body-preview')).toBeNull();
  });

  it('collapses an expanded comment in summary mode when clicked again', () => {
    const multiLineComment = {
      id: 1,
      author: 'reviewer',
      body: 'First line summary.\n\nSecond paragraph detail.',
      createdAt: '2026-06-17T08:00:00.000Z',
    };
    const secondComment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Acknowledged.',
      createdAt: '2026-06-17T09:00:00.000Z',
    };
    const { container, queryByText } = render(
      <ConsoleCommentList
        comments={[multiLineComment, secondComment]}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    const toggleBtns = container.querySelectorAll('.console-comment-toggle');
    fireEvent.click(toggleBtns[0]);
    expect(queryByText('Second paragraph detail.')).toBeInTheDocument();
    fireEvent.click(toggleBtns[0]);
    expect(queryByText('Second paragraph detail.')).toBeNull();
  });

  it('reflects expanded state with is-expanded class to drive wrap layout preventing body from being indented by author and time widths', () => {
    const comment = {
      id: 1,
      author: 'agent',
      body: 'First line\nSecond line\nThird line',
      createdAt: '2026-09-01T10:00:00.000Z',
    };
    const { container } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    const article = container.querySelector('.console-comment');
    expect(article).not.toBeNull();
    if (!article) throw new Error('article not found');
    expect(article.classList.contains('is-expanded')).toBe(true);
    const toggleBtn = article.querySelector('.console-comment-toggle');
    if (!toggleBtn) throw new Error('toggle button not found');
    fireEvent.click(toggleBtn);
    expect(article.classList.contains('is-expanded')).toBe(false);
    fireEvent.click(toggleBtn);
    expect(article.classList.contains('is-expanded')).toBe(true);
  });

  it('resolves same-repo issue references as links when expanded with repoContext', () => {
    const comment = {
      id: 1,
      author: 'agent',
      body: 'See #42 for details.',
      createdAt: '2026-09-06T12:00:00.000Z',
    };
    const { container } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        repoContext={{ owner: 'HiromiShikata', repo: 'test-secretary-repo' }}
      />,
    );
    const article = container.querySelector('.console-comment');
    expect(article).not.toBeNull();
    if (!article) throw new Error('article not found');
    fireEvent.click(article);
    const link = container.querySelector(
      'a[href="https://github.com/HiromiShikata/test-secretary-repo/issues/42"]',
    );
    expect(link).not.toBeNull();
  });

  it('uses renderReferenceLink to render custom React nodes for issue references when expanded', () => {
    const comment = {
      id: 1,
      author: 'agent',
      body: '[secretary #42](https://github.com/HiromiShikata/test-secretary-repo/issues/42)',
      createdAt: '2026-09-06T12:00:00.000Z',
    };
    const mockRenderer = (href: string) => (
      <span data-testid="custom-reference" data-href={href} />
    );
    const { container } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        renderReferenceLink={mockRenderer}
      />,
    );
    const article = container.querySelector('.console-comment');
    expect(article).not.toBeNull();
    if (!article) throw new Error('article not found');
    fireEvent.click(article);
    const ref = container.querySelector('[data-testid="custom-reference"]');
    expect(ref).not.toBeNull();
    expect(ref?.getAttribute('data-href')).toBe(
      'https://github.com/HiromiShikata/test-secretary-repo/issues/42',
    );
  });

  it('restores expanded state from localStorage when persistenceKey is provided', () => {
    const persistenceKey = 'https://github.com/owner/repo/issues/1';
    const firstComment = {
      id: 1,
      author: 'reviewer',
      body: 'First line\nSecond line',
      createdAt: '2026-06-17T08:00:00.000Z',
    };
    const latestComment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Latest comment',
      createdAt: '2026-06-17T10:00:00.000Z',
    };
    const firstKey = `${firstComment.author}:${firstComment.createdAt}:${firstComment.body}`;
    localStorage.setItem(
      `console-comment-expanded:${persistenceKey}`,
      JSON.stringify([firstKey]),
    );
    const { container } = render(
      <ConsoleCommentList
        comments={[firstComment, latestComment]}
        isLoading={false}
        error={null}
        now={now}
        persistenceKey={persistenceKey}
      />,
    );
    const articles = container.querySelectorAll('.console-comment');
    expect(articles[0].classList.contains('is-expanded')).toBe(true);
    expect(
      articles[0].querySelector('.console-comment-body-expanded'),
    ).not.toBeNull();
  });

  it('saves expanded state to localStorage when persistenceKey is provided', () => {
    const persistenceKey = 'https://github.com/owner/repo/issues/2';
    const comment = {
      id: 1,
      author: 'reviewer',
      body: 'A comment body',
      createdAt: '2026-06-17T08:00:00.000Z',
    };
    const latestComment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Latest',
      createdAt: '2026-06-17T10:00:00.000Z',
    };
    const { container } = render(
      <ConsoleCommentList
        comments={[comment, latestComment]}
        isLoading={false}
        error={null}
        now={now}
        persistenceKey={persistenceKey}
      />,
    );
    const toggleBtns = container.querySelectorAll('.console-comment-toggle');
    fireEvent.click(toggleBtns[0]);
    const stored = localStorage.getItem(
      `console-comment-expanded:${persistenceKey}`,
    );
    expect(stored).not.toBeNull();
    if (stored === null) throw new Error('stored should not be null');
    const parsed = JSON.parse(stored);
    const commentKey = `${comment.author}:${comment.createdAt}:${comment.body}`;
    expect(parsed).toContain(commentKey);
  });

  it('does not touch localStorage when persistenceKey is not provided', () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Content',
      createdAt: '2026-09-01T10:00:00.000Z',
    };
    localStorage.clear();
    render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    expect(localStorage.length).toBe(0);
  });

  it('renders a create workflow issue button for each comment when onCreateIssueFromComment is provided', () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Please split the token validation into its own tested function.',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    const onCreateIssueFromComment = {
      id: 1,
      onSubmitProject: jest.fn().mockResolvedValue(undefined),
      onSubmitWorkflow: jest.fn().mockResolvedValue(undefined),
    };
    const { container } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        onCreateIssueFromComment={onCreateIssueFromComment}
      />,
    );
    const btn = container.querySelector(
      '.console-comment-create-workflow-issue',
    );
    expect(btn).not.toBeNull();
  });

  it('does not render a create workflow issue button when onCreateIssueFromComment is not provided', () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Please split the token validation into its own tested function.',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    const { container } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    expect(
      container.querySelector('.console-comment-create-workflow-issue'),
    ).toBeNull();
  });

  it('calls onSubmitWorkflow with comment body as blockquote when the dialog Create button is clicked without switching destination', async () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Please split the token validation into its own tested function.',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    const onSubmitProject = jest.fn().mockResolvedValue(undefined);
    const onSubmitWorkflow = jest.fn().mockResolvedValue(undefined);
    const { container, getByRole, getByLabelText } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        issueUrl="https://github.com/owner/repo/issues/1"
        issueTitle="Source issue title"
        onCreateIssueFromComment={{ onSubmitProject, onSubmitWorkflow }}
      />,
    );
    const btn = container.querySelector(
      '.console-comment-create-workflow-issue',
    );
    if (!btn) throw new Error('button not found');
    fireEvent.click(btn);
    fireEvent.change(getByLabelText('Title'), {
      target: { value: 'New task from comment' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(onSubmitWorkflow).toHaveBeenCalledWith({
        title: 'New task from comment',
        body: 'https://github.com/owner/repo/issues/1\n\nSource issue title\n\n\n\n\n\n> Please split the token validation into its own tested function.',
        storyName: null,
        agentOptionId: null,
        files: [],
      });
    });
    expect(onSubmitProject).not.toHaveBeenCalled();
  });

  it('pre-populates dialog with empty title and comment body as blockquote prefixed by issue url and title', () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'First line\nSecond line',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    const { container, getByRole } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        issueUrl="https://github.com/owner/repo/issues/1"
        issueTitle="My issue title"
        onCreateIssueFromComment={{
          onSubmitProject: jest.fn().mockResolvedValue(undefined),
          onSubmitWorkflow: jest.fn().mockResolvedValue(undefined),
        }}
      />,
    );
    const btn = container.querySelector(
      '.console-comment-create-workflow-issue',
    );
    if (!btn) throw new Error('button not found');
    fireEvent.click(btn);
    const titleTextarea = getByRole('textbox', { name: 'Title' });
    const bodyTextarea = getByRole('textbox', { name: 'Body' });
    expect((titleTextarea as HTMLTextAreaElement).value).toBe('');
    expect((bodyTextarea as HTMLTextAreaElement).value).toBe(
      'https://github.com/owner/repo/issues/1\n\nMy issue title\n\n\n\n\n\n> First line\n> Second line',
    );
  });

  it('pre-populates dialog body with title prefix when issueTitle is provided but issueUrl is absent', () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'A comment body',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    const { container, getByRole } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        issueTitle="Only title provided"
        onCreateIssueFromComment={{
          onSubmitProject: jest.fn().mockResolvedValue(undefined),
          onSubmitWorkflow: jest.fn().mockResolvedValue(undefined),
        }}
      />,
    );
    const btn = container.querySelector(
      '.console-comment-create-workflow-issue',
    );
    if (!btn) throw new Error('button not found');
    fireEvent.click(btn);
    const bodyTextarea = getByRole('textbox', { name: 'Body' });
    expect((bodyTextarea as HTMLTextAreaElement).value).toBe(
      'Only title provided\n\n\n\n\n\n> A comment body',
    );
  });

  it('pre-populates dialog body with only comment blockquote when no issueUrl or issueTitle is provided', () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'A comment body',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    const { container, getByRole } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        onCreateIssueFromComment={{
          onSubmitProject: jest.fn().mockResolvedValue(undefined),
          onSubmitWorkflow: jest.fn().mockResolvedValue(undefined),
        }}
      />,
    );
    const btn = container.querySelector(
      '.console-comment-create-workflow-issue',
    );
    if (!btn) throw new Error('button not found');
    fireEvent.click(btn);
    const bodyTextarea = getByRole('textbox', { name: 'Body' });
    expect((bodyTextarea as HTMLTextAreaElement).value).toBe(
      '> A comment body',
    );
  });

  it('disables the dialog submit button while onSubmitWorkflow is in progress', async () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'A comment body',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    let resolveSubmit!: () => void;
    const onSubmitProject = jest.fn().mockResolvedValue(undefined);
    const onSubmitWorkflow = jest.fn().mockReturnValue(
      new Promise<void>((resolve) => {
        resolveSubmit = resolve;
      }),
    );
    const { container, getByRole, getByLabelText } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        onCreateIssueFromComment={{ onSubmitProject, onSubmitWorkflow }}
      />,
    );
    const btn = container.querySelector(
      '.console-comment-create-workflow-issue',
    );
    if (!btn) throw new Error('button not found');
    fireEvent.click(btn);
    fireEvent.change(getByLabelText('Title'), {
      target: { value: 'Task title' },
    });
    const createBtn = getByRole('button', { name: 'Create' });
    fireEvent.click(createBtn);
    await waitFor(() => {
      expect(createBtn).toBeDisabled();
    });
    resolveSubmit();
  });

  it('shows error in the dialog when onSubmitWorkflow rejects', async () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'A comment body',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    const onSubmitProject = jest.fn().mockResolvedValue(undefined);
    const onSubmitWorkflow = jest
      .fn()
      .mockRejectedValue(new Error('Server error'));
    const { container, getByRole, getByText, getByLabelText } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        onCreateIssueFromComment={{ onSubmitProject, onSubmitWorkflow }}
      />,
    );
    const btn = container.querySelector(
      '.console-comment-create-workflow-issue',
    );
    if (!btn) throw new Error('button not found');
    fireEvent.click(btn);
    fireEvent.change(getByLabelText('Title'), {
      target: { value: 'Task title' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(getByText('Server error')).toBeInTheDocument();
    });
  });

  it('opens a dialog when the create workflow issue button is clicked instead of calling the callback directly', () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Please split the token validation into its own tested function.',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    const onSubmitProject = jest.fn().mockResolvedValue(undefined);
    const onSubmitWorkflow = jest.fn().mockResolvedValue(undefined);
    const { container, queryByRole } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        onCreateIssueFromComment={{ onSubmitProject, onSubmitWorkflow }}
      />,
    );
    const btn = container.querySelector(
      '.console-comment-create-workflow-issue',
    );
    if (!btn) throw new Error('button not found');
    fireEvent.click(btn);
    expect(onSubmitProject).not.toHaveBeenCalled();
    expect(onSubmitWorkflow).not.toHaveBeenCalled();
    expect(queryByRole('dialog')).not.toBeNull();
  });

  it('opens the comment-triggered dialog with Workflow already selected as the destination', () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Please split the token validation into its own tested function.',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    const onSubmitProject = jest.fn().mockResolvedValue(undefined);
    const onSubmitWorkflow = jest.fn().mockResolvedValue(undefined);
    const { container, getByRole } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        onCreateIssueFromComment={{ onSubmitProject, onSubmitWorkflow }}
      />,
    );
    const btn = container.querySelector(
      '.console-comment-create-workflow-issue',
    );
    if (!btn) throw new Error('button not found');
    fireEvent.click(btn);
    expect(
      getByRole('button', { name: 'Workflow' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      getByRole('button', { name: 'Project' }).getAttribute('aria-pressed'),
    ).toBe('false');
  });

  it('starts with No story and submits the story chosen explicitly from the comment-triggered dialog', async () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Please split the token validation into its own tested function.',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    const onSubmitProject = jest.fn().mockResolvedValue(undefined);
    const onSubmitWorkflow = jest.fn().mockResolvedValue(undefined);
    const { container, getByRole, getByLabelText } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        storyEntries={[
          {
            storyName: 'TDPM Console port',
            storyOptionId: 'st1',
            color: 'BLUE',
            description: '',
            openItemCount: 0,
            storyViewUrl: null,
            items: [],
          },
        ]}
        onCreateIssueFromComment={{ onSubmitProject, onSubmitWorkflow }}
      />,
    );
    const btn = container.querySelector(
      '.console-comment-create-workflow-issue',
    );
    if (!btn) throw new Error('button not found');
    fireEvent.click(btn);
    expect(
      getByRole('button', { name: 'No story' }).getAttribute('aria-pressed'),
    ).toBe('true');
    fireEvent.click(getByRole('button', { name: 'TDPM Console port' }));
    fireEvent.change(getByLabelText('Title'), {
      target: { value: 'Workflow task from comment' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(onSubmitWorkflow).toHaveBeenCalledWith(
        expect.objectContaining({ storyName: 'TDPM Console port' }),
      );
    });
  });

  it('calls onSubmitProject and not onSubmitWorkflow when Project is selected before Create is clicked in the comment-triggered dialog', async () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Please split the token validation into its own tested function.',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    const onSubmitProject = jest.fn().mockResolvedValue(undefined);
    const onSubmitWorkflow = jest.fn().mockResolvedValue(undefined);
    const { container, getByRole, getByLabelText } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        issueUrl="https://github.com/owner/repo/issues/1"
        issueTitle="Source issue title"
        onCreateIssueFromComment={{ onSubmitProject, onSubmitWorkflow }}
      />,
    );
    const btn = container.querySelector(
      '.console-comment-create-workflow-issue',
    );
    if (!btn) throw new Error('button not found');
    fireEvent.click(btn);
    fireEvent.click(getByRole('button', { name: 'Project' }));
    fireEvent.change(getByLabelText('Title'), {
      target: { value: 'Project destination from comment' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(onSubmitProject).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Project destination from comment' }),
      );
    });
    expect(onSubmitWorkflow).not.toHaveBeenCalled();
  });

  it('lets a button inside an expanded comment body run its click handler', () => {
    const onClick = jest.fn();
    const comment = {
      id: 1,
      author: 'agent',
      body: 'First line\nSecond line',
      createdAt: '2026-09-01T10:00:00.000Z',
    };
    const { container } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    const body = container.querySelector('.console-comment-body-expanded');
    if (!body) throw new Error('body not found');
    const button = document.createElement('button');
    button.addEventListener('click', onClick);
    document.addEventListener('click', onClick);
    body.appendChild(button);
    try {
      fireEvent.click(button);
      expect(onClick).toHaveBeenCalledTimes(2);
    } finally {
      document.removeEventListener('click', onClick);
    }
  });

  it('does not propagate click events from the expanded body to ancestor elements', () => {
    const comment = {
      id: 1,
      author: 'agent',
      body: 'First line\nSecond line visible only when expanded',
      createdAt: '2026-09-01T10:00:00.000Z',
    };
    const { container } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    const body = container.querySelector('.console-comment-body-expanded');
    if (!body) throw new Error('body not found');
    let clickReachedDocument = false;
    const handler = () => {
      clickReachedDocument = true;
    };
    document.addEventListener('click', handler);
    try {
      fireEvent.click(body);
      expect(clickReachedDocument).toBe(false);
    } finally {
      document.removeEventListener('click', handler);
    }
  });
});

describe('ConsoleCommentList checkbox-toggle callback DOM stability regression (the per-comment callback ConsoleCommentList builds for ConsoleMarkdownContent is a new function literal on every render, so a now-only refresh tick still tears down already-rendered markdown content)', () => {
  const buildComment = (body: string) => ({
    id: 1,
    author: 'agent',
    body,
    createdAt: '2026-06-17T10:00:00.000Z',
  });

  it('keeps the inline code DOM node stable across a rerender where only now changes and comments/onCommentCheckboxToggle stay the same reference (SC-001)', async () => {
    const comment = buildComment('See `npm test` for details.');
    const comments = [comment];
    const onCommentCheckboxToggle = jest.fn();
    const { container, rerender, findByRole } = render(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now}
        onCommentCheckboxToggle={onCommentCheckboxToggle}
      />,
    );
    await findByRole('button', { name: 'npm test' });
    const codeElementAfterFirstRender = container.querySelector('code');
    expect(codeElementAfterFirstRender).not.toBeNull();
    rerender(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now + 1000}
        onCommentCheckboxToggle={onCommentCheckboxToggle}
      />,
    );
    const codeElementAfterSecondRender = container.querySelector('code');
    expect(codeElementAfterSecondRender).toBe(codeElementAfterFirstRender);
  });

  it('keeps the fenced code block container DOM node stable across a rerender where only now changes and comments/onCommentCheckboxToggle stay the same reference (SC-002)', async () => {
    const comment = buildComment('```ts\nconst first = 1;\n```');
    const comments = [comment];
    const onCommentCheckboxToggle = jest.fn();
    const { container, rerender, findByRole } = render(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now}
        onCommentCheckboxToggle={onCommentCheckboxToggle}
      />,
    );
    await findByRole('button', { name: 'Copy code' });
    const codeBlockAfterFirstRender = container.querySelector(
      '.console-markdown-code-block',
    );
    expect(codeBlockAfterFirstRender).not.toBeNull();
    rerender(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now + 1000}
        onCommentCheckboxToggle={onCommentCheckboxToggle}
      />,
    );
    const codeBlockAfterSecondRender = container.querySelector(
      '.console-markdown-code-block',
    );
    expect(codeBlockAfterSecondRender).toBe(codeBlockAfterFirstRender);
  });

  it('keeps the decorated reference-link host DOM node stable across a rerender where only now changes and comments/onCommentCheckboxToggle stay the same reference (SC-003)', () => {
    const comment = buildComment(
      '[secretary #42](https://github.com/HiromiShikata/test-secretary-repo/issues/42)',
    );
    const comments = [comment];
    const mockRenderer = (href: string) => (
      <span data-testid="custom-reference" data-href={href} />
    );
    const onCommentCheckboxToggle = jest.fn();
    const { container, rerender } = render(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now}
        renderReferenceLink={mockRenderer}
        onCommentCheckboxToggle={onCommentCheckboxToggle}
      />,
    );
    const referenceAfterFirstRender = container.querySelector(
      '[data-testid="custom-reference"]',
    );
    expect(referenceAfterFirstRender).not.toBeNull();
    rerender(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now + 1000}
        renderReferenceLink={mockRenderer}
        onCommentCheckboxToggle={onCommentCheckboxToggle}
      />,
    );
    const referenceAfterSecondRender = container.querySelector(
      '[data-testid="custom-reference"]',
    );
    expect(referenceAfterSecondRender).toBe(referenceAfterFirstRender);
  });

  const simulateWindowScroll = (scrollY: number) => {
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      value: scrollY,
    });
    fireEvent.scroll(window);
  };

  it('keeps the inline code, fenced code block, and reference-link DOM nodes stable across a rerender where only now changes while the page is scrolled up and down during the idle window (SC-007)', async () => {
    const inlineCodeComment = buildComment('See `npm test` for details.');
    const inlineCodeComments = [inlineCodeComment];
    const onCommentCheckboxToggleForInlineCode = jest.fn();
    const inlineCodeRender = render(
      <ConsoleCommentList
        comments={inlineCodeComments}
        isLoading={false}
        error={null}
        now={now}
        onCommentCheckboxToggle={onCommentCheckboxToggleForInlineCode}
      />,
    );
    await inlineCodeRender.findByRole('button', { name: 'npm test' });
    const codeElementAfterFirstRender =
      inlineCodeRender.container.querySelector('code');
    expect(codeElementAfterFirstRender).not.toBeNull();
    simulateWindowScroll(400);
    inlineCodeRender.rerender(
      <ConsoleCommentList
        comments={inlineCodeComments}
        isLoading={false}
        error={null}
        now={now + 1000}
        onCommentCheckboxToggle={onCommentCheckboxToggleForInlineCode}
      />,
    );
    simulateWindowScroll(0);
    const codeElementAfterSecondRender =
      inlineCodeRender.container.querySelector('code');
    expect(codeElementAfterSecondRender).toBe(codeElementAfterFirstRender);

    const fencedCodeBlockComment = buildComment('```ts\nconst first = 1;\n```');
    const fencedCodeBlockComments = [fencedCodeBlockComment];
    const onCommentCheckboxToggleForFencedCodeBlock = jest.fn();
    const fencedCodeBlockRender = render(
      <ConsoleCommentList
        comments={fencedCodeBlockComments}
        isLoading={false}
        error={null}
        now={now}
        onCommentCheckboxToggle={onCommentCheckboxToggleForFencedCodeBlock}
      />,
    );
    await fencedCodeBlockRender.findByRole('button', { name: 'Copy code' });
    const codeBlockAfterFirstRender =
      fencedCodeBlockRender.container.querySelector(
        '.console-markdown-code-block',
      );
    expect(codeBlockAfterFirstRender).not.toBeNull();
    simulateWindowScroll(800);
    fencedCodeBlockRender.rerender(
      <ConsoleCommentList
        comments={fencedCodeBlockComments}
        isLoading={false}
        error={null}
        now={now + 1000}
        onCommentCheckboxToggle={onCommentCheckboxToggleForFencedCodeBlock}
      />,
    );
    simulateWindowScroll(0);
    const codeBlockAfterSecondRender =
      fencedCodeBlockRender.container.querySelector(
        '.console-markdown-code-block',
      );
    expect(codeBlockAfterSecondRender).toBe(codeBlockAfterFirstRender);

    const referenceLinkComment = buildComment(
      '[secretary #42](https://github.com/HiromiShikata/test-secretary-repo/issues/42)',
    );
    const referenceLinkComments = [referenceLinkComment];
    const mockRenderer = (href: string) => (
      <span data-testid="custom-reference" data-href={href} />
    );
    const onCommentCheckboxToggleForReferenceLink = jest.fn();
    const referenceLinkRender = render(
      <ConsoleCommentList
        comments={referenceLinkComments}
        isLoading={false}
        error={null}
        now={now}
        renderReferenceLink={mockRenderer}
        onCommentCheckboxToggle={onCommentCheckboxToggleForReferenceLink}
      />,
    );
    const referenceAfterFirstRender =
      referenceLinkRender.container.querySelector(
        '[data-testid="custom-reference"]',
      );
    expect(referenceAfterFirstRender).not.toBeNull();
    simulateWindowScroll(1200);
    referenceLinkRender.rerender(
      <ConsoleCommentList
        comments={referenceLinkComments}
        isLoading={false}
        error={null}
        now={now + 1000}
        renderReferenceLink={mockRenderer}
        onCommentCheckboxToggle={onCommentCheckboxToggleForReferenceLink}
      />,
    );
    simulateWindowScroll(0);
    const referenceAfterSecondRender =
      referenceLinkRender.container.querySelector(
        '[data-testid="custom-reference"]',
      );
    expect(referenceAfterSecondRender).toBe(referenceAfterFirstRender);
  });
});

describe('ConsoleCommentList copy-feedback persistence regression (the copy control remounts via its own now-only rerender of ConsoleCommentList, resetting its feedback before the 1500ms timer elapses)', () => {
  const buildComment = (body: string) => ({
    id: 1,
    author: 'agent',
    body,
    createdAt: '2026-06-17T10:00:00.000Z',
  });

  it('keeps the inline code "Copied" feedback visible across a rerender where only now changes (SC-004)', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const comment = buildComment('See `npm test` for details.');
    const comments = [comment];
    const onCommentCheckboxToggle = jest.fn();
    const { findByRole, getByText, rerender } = render(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now}
        onCommentCheckboxToggle={onCommentCheckboxToggle}
      />,
    );
    const trigger = await findByRole('button', { name: 'npm test' });
    await act(async () => {
      fireEvent.click(trigger);
    });
    expect(getByText('Copied')).toBeInTheDocument();
    rerender(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now + 1000}
        onCommentCheckboxToggle={onCommentCheckboxToggle}
      />,
    );
    expect(getByText('Copied')).toBeInTheDocument();
  });

  it('keeps the inline code "Copy failed" feedback visible across a rerender where only now changes (SC-004)', async () => {
    const writeText = jest.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: jest.fn().mockReturnValue(false),
    });
    const comment = buildComment('See `npm test` for details.');
    const comments = [comment];
    const onCommentCheckboxToggle = jest.fn();
    const { findByRole, getByText, rerender } = render(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now}
        onCommentCheckboxToggle={onCommentCheckboxToggle}
      />,
    );
    const trigger = await findByRole('button', { name: 'npm test' });
    await act(async () => {
      fireEvent.click(trigger);
    });
    expect(getByText('Copy failed')).toBeInTheDocument();
    rerender(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now + 1000}
        onCommentCheckboxToggle={onCommentCheckboxToggle}
      />,
    );
    expect(getByText('Copy failed')).toBeInTheDocument();
  });

  it('keeps the fenced code block "Copied" feedback visible across a rerender where only now changes (SC-009)', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const comment = buildComment('```ts\nconst first = 1;\n```');
    const comments = [comment];
    const onCommentCheckboxToggle = jest.fn();
    const { findByRole, getByText, rerender } = render(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now}
        onCommentCheckboxToggle={onCommentCheckboxToggle}
      />,
    );
    const trigger = await findByRole('button', { name: 'Copy code' });
    await act(async () => {
      fireEvent.click(trigger);
    });
    expect(getByText('Copied')).toBeInTheDocument();
    rerender(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now + 1000}
        onCommentCheckboxToggle={onCommentCheckboxToggle}
      />,
    );
    expect(getByText('Copied')).toBeInTheDocument();
  });

  it('keeps the fenced code block "Copy failed" feedback visible across a rerender where only now changes (SC-009)', async () => {
    const writeText = jest.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: jest.fn().mockReturnValue(false),
    });
    const comment = buildComment('```ts\nconst first = 1;\n```');
    const comments = [comment];
    const onCommentCheckboxToggle = jest.fn();
    const { findByRole, getByText, rerender } = render(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now}
        onCommentCheckboxToggle={onCommentCheckboxToggle}
      />,
    );
    const trigger = await findByRole('button', { name: 'Copy code' });
    await act(async () => {
      fireEvent.click(trigger);
    });
    expect(getByText('Copy failed')).toBeInTheDocument();
    rerender(
      <ConsoleCommentList
        comments={comments}
        isLoading={false}
        error={null}
        now={now + 1000}
        onCommentCheckboxToggle={onCommentCheckboxToggle}
      />,
    );
    expect(getByText('Copy failed')).toBeInTheDocument();
  });
});

describe('ConsoleCommentList independent per-comment elapsed-time label updates', () => {
  it('updates each comment elapsed-time label on its own schedule as now advances, independent of the other comment underlying age (SC-010)', () => {
    const oldComment = {
      id: 1,
      author: 'reviewer',
      body: 'Old comment body',
      createdAt: new Date(now - 3 * 60 * 60 * 1000).toISOString(),
    };
    const freshComment = {
      id: 2,
      author: 'agent',
      body: 'Fresh comment body',
      createdAt: new Date(now - 10 * 1000).toISOString(),
    };
    const { container, rerender } = render(
      <ConsoleCommentList
        comments={[oldComment, freshComment]}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    const readLabels = (): string[] =>
      Array.from(container.querySelectorAll('.console-comment-time')).map(
        (element) => element.textContent ?? '',
      );
    const labelsAtStart = readLabels();
    expect(labelsAtStart).toEqual(['3 hours ago', 'just now']);

    rerender(
      <ConsoleCommentList
        comments={[oldComment, freshComment]}
        isLoading={false}
        error={null}
        now={now + 20 * 1000}
      />,
    );
    const labelsAfter20Seconds = readLabels();
    expect(labelsAfter20Seconds).toEqual(['3 hours ago', 'just now']);

    rerender(
      <ConsoleCommentList
        comments={[oldComment, freshComment]}
        isLoading={false}
        error={null}
        now={now + 60 * 1000}
      />,
    );
    const labelsAfter60Seconds = readLabels();
    expect(labelsAfter60Seconds).toEqual(['3 hours ago', '1 minute ago']);

    expect(labelsAfter60Seconds[0]).toBe(labelsAtStart[0]);
    expect(labelsAfter60Seconds[1]).not.toBe(labelsAtStart[1]);
  });
});

describe('ConsoleCommentList checkbox-toggle callback invocation and disabled-without-handler pin tests', () => {
  it('invokes onCommentCheckboxToggle with the clicked comment and checkbox index when a checkbox is clicked', async () => {
    const comment = {
      id: 1,
      author: 'agent',
      body: '- [ ] first task\n- [x] second task',
      createdAt: '2026-06-17T10:00:00.000Z',
    };
    const onCommentCheckboxToggle = jest.fn();
    const { container } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
        onCommentCheckboxToggle={onCommentCheckboxToggle}
      />,
    );
    await waitFor(() => {
      expect(container.querySelectorAll('input[type="checkbox"]').length).toBe(
        2,
      );
    });
    const secondCheckbox = container.querySelector<HTMLInputElement>(
      'input[type="checkbox"][data-checkbox-index="1"]',
    );
    expect(secondCheckbox).not.toBeNull();
    fireEvent.click(secondCheckbox as HTMLInputElement);
    expect(onCommentCheckboxToggle).toHaveBeenCalledTimes(1);
    expect(onCommentCheckboxToggle).toHaveBeenCalledWith(comment, 1);
  });

  it('renders checkboxes disabled and fires no callback on click when onCommentCheckboxToggle is not provided', async () => {
    const comment = {
      id: 1,
      author: 'agent',
      body: '- [ ] first task\n- [x] second task',
      createdAt: '2026-06-17T10:00:00.000Z',
    };
    const { container } = render(
      <ConsoleCommentList
        comments={[comment]}
        isLoading={false}
        error={null}
        now={now}
      />,
    );
    await waitFor(() => {
      expect(container.querySelectorAll('input[type="checkbox"]').length).toBe(
        2,
      );
    });
    const checkboxes = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    checkboxes.forEach((checkbox) => {
      expect(checkbox.disabled).toBe(true);
    });
    const checkedBefore = checkboxes.map((checkbox) => checkbox.checked);
    checkboxes.forEach((checkbox) => {
      fireEvent.click(checkbox);
    });
    const checkedAfter = checkboxes.map((checkbox) => checkbox.checked);
    expect(checkedAfter).toEqual(checkedBefore);
  });
});
