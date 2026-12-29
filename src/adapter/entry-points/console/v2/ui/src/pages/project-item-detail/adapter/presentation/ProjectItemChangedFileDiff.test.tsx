/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { ProjectItemChangedFileDiff } from './ProjectItemChangedFileDiff';

const patch = [
  '@@ -1,2 +1,3 @@ first hunk',
  ' context',
  '-deleted',
  '+added',
  '@@ -8 +9 @@ second hunk',
  ' second context',
].join('\n');

const renderDiff = (
  pendingReviewComments: Array<{
    operationId: string;
    line: number;
    side: 'LEFT' | 'RIGHT';
    body: string;
  }> = [],
) => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  root.render(
    <ProjectItemChangedFileDiff
      path="src/example.ts"
      patch={patch}
      pendingReviewComments={pendingReviewComments}
      onAddReviewComment={vi.fn(async () => undefined)}
    />,
  );
  return { container, root };
};

describe('ProjectItemChangedFileDiff', () => {
  it('renders hunk headers and add, delete, and context rows', async () => {
    const { container, root } = renderDiff();
    await act(async () => undefined);
    expect(
      container.querySelector('table.console-file-diff-table'),
    ).not.toBeNull();
    expect(container.textContent).toContain('@@ -1,2 +1,3 @@ first hunk');
    expect(container.textContent).toContain('deleted');
    expect(container.textContent).toContain('added');
    expect(container.textContent).toContain('second context');
    expect(
      container.querySelectorAll('button[aria-label^="Comment on line"]')
        .length,
    ).toBe(4);
    root.unmount();
  });

  it('opens a composer, disables blank submission, and submits the line target', async () => {
    const onAddReviewComment = vi.fn(async () => undefined);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    root.render(
      <ProjectItemChangedFileDiff
        path="src/example.ts"
        patch={patch}
        pendingReviewComments={[]}
        onAddReviewComment={onAddReviewComment}
      />,
    );
    await act(async () => undefined);
    const addButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Comment on line 2 (RIGHT)"]',
    );
    expect(addButton).not.toBeNull();
    await act(async () => addButton?.click());
    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Review comment"]',
    );
    expect(textarea).not.toBeNull();
    expect(
      container.querySelector<HTMLButtonElement>('button[type="submit"]')
        ?.disabled,
    ).toBe(true);
    await act(async () => {
      if (textarea) {
        textarea.value = '  explain this addition  ';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[type="submit"]')
        ?.click(),
    );
    expect(onAddReviewComment).toHaveBeenCalledWith({
      path: 'src/example.ts',
      line: 2,
      side: 'RIGHT',
      body: 'explain this addition',
    });
    root.unmount();
  });

  it('does not render a comment button on hunk rows and shows pending comments on their line', async () => {
    const { container, root } = renderDiff([
      { operationId: 'op-1', line: 1, side: 'RIGHT', body: 'pending review' },
    ]);
    await act(async () => undefined);
    expect(
      container.querySelector('button[aria-label="Comment on line 1 (RIGHT)"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('button[aria-label="Comment on line 0 (RIGHT)"]'),
    ).toBeNull();
    expect(container.textContent).toContain('pending review');
    root.unmount();
  });

  it('renders the line comment control as a plus glyph in a leading cell, as V1 does', async () => {
    const { container, root } = renderDiff();
    await act(async () => undefined);
    const button = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Comment on line 2 (RIGHT)"]',
    );
    expect(button).not.toBeNull();
    expect(button?.textContent).toBe('+');
    expect(button?.className).toBe('console-file-diff-comment-button');
    expect(button?.closest('tr')?.firstElementChild?.className).toBe(
      'console-file-diff-comment-cell',
    );
    root.unmount();
  });
});
