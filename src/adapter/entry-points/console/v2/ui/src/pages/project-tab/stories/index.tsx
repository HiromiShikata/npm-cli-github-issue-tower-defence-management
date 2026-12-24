import { useState } from 'react';
import { StoryTabList } from './adapter/presentation/StoryTabList';
import { useStoryTabScreen } from './adapter/repository/useStoryTabScreen';
import { buildStoryTabRows, buildStoryTabSummary } from './domain/storyTabRows';

export const StoryTabPage = ({
  pjcode,
  screenUrl,
}: {
  pjcode: string;
  screenUrl: string;
}) => {
  const state = useStoryTabScreen(pjcode, screenUrl);
  const [expandedStoryIds, setExpandedStoryIds] = useState<string[]>([]);

  if (state.kind === 'loading') return <p>Loading stories...</p>;
  if (state.kind === 'failed')
    return <p>{`Failed to load stories: ${state.message}`}</p>;

  const rows = buildStoryTabRows({
    stories: state.stories,
    items: state.items,
  });
  const summary = buildStoryTabSummary({
    stories: state.stories,
    items: state.items,
  });
  const toggleStory = (storyOptionId: string) =>
    setExpandedStoryIds((current) =>
      current.includes(storyOptionId)
        ? current.filter((id) => id !== storyOptionId)
        : [...current, storyOptionId],
    );

  return (
    <StoryTabList
      rows={rows}
      summary={summary}
      expandedStoryIds={expandedStoryIds}
      onToggleStory={toggleStory}
    />
  );
};
