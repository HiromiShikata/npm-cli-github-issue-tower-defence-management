import { render } from '@testing-library/react';
import { ConsoleStoryCountSummary } from './ConsoleStoryCountSummary';

describe('ConsoleStoryCountSummary', () => {
  it('renders the Tasks and Stories lines as filtered / total', () => {
    const { getByTestId } = render(
      <ConsoleStoryCountSummary
        counts={{
          tasks: { filtered: 105, total: 412 },
          stories: { filtered: 15, total: 40 },
        }}
      />,
    );
    const summary = getByTestId('console-story-count-summary');
    expect(summary.textContent).toContain('Tasks 105 / 412');
    expect(summary.textContent).toContain('Stories 15 / 40');
  });

  it('renders the numbers in bold and the labels outside the bold element', () => {
    const { getByTestId } = render(
      <ConsoleStoryCountSummary
        counts={{
          tasks: { filtered: 1, total: 2 },
          stories: { filtered: 3, total: 4 },
        }}
      />,
    );
    const bold = Array.from(
      getByTestId('console-story-count-summary').querySelectorAll('strong'),
    ).map((node) => node.textContent);
    expect(bold).toEqual(['1 / 2', '3 / 4']);
  });
});
