import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ProjectTabPage } from './index';

vi.mock('@tanstack/react-router', () => ({
  useParams: () => ({ tabSegment: 'prs' }),
}));

describe('ProjectTabPage Awaiting Owner read site', () => {
  it('hides the executive summary and action button when the device switch is off', () => {
    const markup = renderToStaticMarkup(<ProjectTabPage />);

    expect(markup).toContain('Awaiting Owner');
    expect(markup).not.toContain('Executive summary');
    expect(markup).not.toContain('Action button');
  });
});
