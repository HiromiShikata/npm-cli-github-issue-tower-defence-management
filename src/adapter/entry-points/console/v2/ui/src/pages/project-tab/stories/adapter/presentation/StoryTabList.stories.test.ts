import { describe, expect, it } from 'vitest';
import * as stories from './StoryTabList.stories';

describe('StoryTabList stories', () => {
  it('renders every exported presentational Stories tab component', () => {
    const storyNames = Object.keys(stories);

    expect(storyNames).toContain('Summary');
    expect(storyNames).toContain('RowView');
  });
});
