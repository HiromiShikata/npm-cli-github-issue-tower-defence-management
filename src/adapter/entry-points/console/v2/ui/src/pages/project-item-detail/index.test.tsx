import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ProjectItemDetailPage } from './index';

describe('ProjectItemDetailPage comment read site', () => {
  it('renders the comment list using the device fold counts', () => {
    const markup = renderToStaticMarkup(<ProjectItemDetailPage />);

    expect(markup).toContain('Comments');
    expect(markup).toContain('Oldest');
    expect(markup).toContain('Latest');
  });
});
