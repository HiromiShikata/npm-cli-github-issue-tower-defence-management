import type { ConsoleStoryCounts } from '../../logic/consoleStoryCounts';

export type ConsoleStoryCountSummaryProps = {
  counts: ConsoleStoryCounts;
};

export const ConsoleStoryCountSummary = ({
  counts,
}: ConsoleStoryCountSummaryProps) => (
  <div
    className="console-story-count-summary"
    data-testid="console-story-count-summary"
  >
    <div>
      Tasks{' '}
      <strong>
        {counts.tasks.filtered} / {counts.tasks.total}
      </strong>
    </div>
    <div>
      Stories{' '}
      <strong>
        {counts.stories.filtered} / {counts.stories.total}
      </strong>
    </div>
  </div>
);
