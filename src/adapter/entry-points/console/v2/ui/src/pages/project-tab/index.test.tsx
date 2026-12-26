import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

let tabSegment = 'stories';
vi.mock('@tanstack/react-router', () => ({
  useParams: () => ({ tabSegment }),
}));

import { ProjectTabPage } from './index';

describe('ProjectTabPage', () => {
  it('keeps Stories routed to its existing Stories behaviour', () => {
    expect(renderToStaticMarkup(<ProjectTabPage />)).toContain('Stories');
  });

  it('keeps an unknown segment as Not found', () => {
    tabSegment = 'unknown';
    expect(renderToStaticMarkup(<ProjectTabPage />)).toContain('Not found');
  });

  it.each([
    'todo-by-human',
    'prs',
    'failed-preparation',
    'workflow-blocker',
    'queued',
  ])('renders ItemTabPage for %s', (segment) => {
    tabSegment = segment;
    const markup = renderToStaticMarkup(<ProjectTabPage />);
    expect(markup).toContain('Loading list...');
    expect(markup).not.toContain('Failed to load list: project not cached');
  });
});
