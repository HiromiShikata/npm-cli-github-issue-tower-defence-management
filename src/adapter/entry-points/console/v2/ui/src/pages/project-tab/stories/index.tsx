import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { dexieOpenLocalStore } from '../../../adapter/repository/dexieLocalStore';
import { buildV2ProjectItemDetailPath } from '../../../domain/ConsoleRoutePath';
import type { ProjectItem } from '../../../domain/ProjectItem';
import { createInMemoryClock } from '../../../usecase/inMemoryClock';
import { StoryTabList } from './adapter/presentation/StoryTabList';
import { storyTabTaskChange } from './adapter/repository/storyTabTaskChange';
import { useStoryTabScreen } from './adapter/repository/useStoryTabScreen';
import {
  buildStoryTabRows,
  buildStoryTabSummary,
  DEFAULT_STORY_TAB_FILTER,
  type StoryTabFilter,
} from './domain/storyTabRows';
import {
  readStoryTabViewState,
  type StoryTabRowField,
  writeStoryTabViewState,
} from './domain/storyTabViewState';

export const StoryTabPage = ({
  pjcode,
  screenUrl,
}: {
  pjcode: string;
  screenUrl: string;
}) => {
  const state = useStoryTabScreen(pjcode, screenUrl);
  const [expandedStoryIds, setExpandedStoryIds] = useState<string[]>([]);
  const [viewState, setViewState] = useState(() =>
    readStoryTabViewState(window.location.search),
  );
  const [filter, setFilter] = useState<StoryTabFilter>(
    DEFAULT_STORY_TAB_FILTER,
  );
  const [revision, setRevision] = useState(0);
  const [displayItems, setDisplayItems] = useState<ProjectItem[] | null>(null);

  useEffect(() => {
    const onPopState = () =>
      setViewState(readStoryTabViewState(window.location.search));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  useEffect(
    () =>
      setFilter((current) => ({
        ...current,
        searchQuery: viewState.searchQuery,
        selectedStatuses: viewState.selectedStatuses,
      })),
    [viewState],
  );

  if (state.kind === 'loading') return <p>Loading stories...</p>;
  if (state.kind === 'failed')
    return <p>{`Failed to load stories: ${state.message}`}</p>;

  const rows = buildStoryTabRows({
    stories: state.stories,
    items: displayItems ?? state.items,
    filter,
  });
  const summary = buildStoryTabSummary({
    stories: state.stories,
    items: displayItems ?? state.items,
    filter,
  });
  const toggleStory = (storyOptionId: string) =>
    setExpandedStoryIds((current) =>
      current.includes(storyOptionId)
        ? current.filter((id) => id !== storyOptionId)
        : [...current, storyOptionId],
    );

  const changeFilter = (next: StoryTabFilter) => {
    setFilter(next);
    const nextView = {
      ...viewState,
      searchQuery: next.searchQuery,
      selectedStatuses: next.selectedStatuses,
    };
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${writeStoryTabViewState(window.location.search, nextView)}`,
    );
    setViewState(nextView);
  };
  const changeFields = (fields: StoryTabRowField[]) => {
    const nextView = { ...viewState, shownRowFields: fields };
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${writeStoryTabViewState(window.location.search, nextView)}`,
    );
    setViewState(nextView);
  };
  const taskChange = async (
    projectItemId: string,
    change: Parameters<ReturnType<typeof storyTabTaskChange>>[0]['change'],
  ) => {
    flushSync(() => {
      setRevision((value) => value + 1);
      if (change.field === 'storyOptionId') {
        setFilter((current) => ({ ...current, hideArchived: false }));
      }
      setDisplayItems((current) =>
        (current ?? state.items).map((item) => {
          if (item.projectItemId !== projectItemId) return item;
          switch (change.field) {
            case 'status':
              return { ...item, status: change.status };
            case 'storyOptionId':
              return item;
            case 'agent':
              return { ...item, agent: change.agent };
            case 'nextActionDate':
              return { ...item, nextActionDate: change.nextActionDate };
            case 'nextActionHour':
              return { ...item, nextActionHour: change.nextActionHour };
            case 'dependedIssueUrls':
              return {
                ...item,
                dependedIssueUrls: [...change.dependedIssueUrls],
              };
            default:
              return item;
          }
        }),
      );
    });
    const store = await dexieOpenLocalStore();
    const result = await storyTabTaskChange({
      localStore: store.repositories,
      clock: createInMemoryClock(),
      createOperationId: () => crypto.randomUUID(),
    })({ pjcode, screenUrl, projectItemId, change });
    store.close();
    if (result.kind === 'failed') setRevision((value) => value + 1);
  };
  void revision;
  const statusOptionNames = state.project.statusOptions?.map(
    (option) => option.name,
  ) ?? [
    ...new Set(
      state.items
        .map((item) => item.status)
        .filter((status): status is string => status !== null),
    ),
    'Done',
  ];
  return (
    <StoryTabList
      rows={rows}
      summary={summary}
      filter={filter}
      shownRowFields={viewState.shownRowFields}
      statusOptionNames={statusOptionNames}
      agentNames={[]}
      storyOptions={state.stories.map((story) => ({
        storyOptionId: story.storyOptionId,
        name: story.name,
      }))}
      expandedStoryIds={expandedStoryIds}
      onToggleStory={toggleStory}
      onFilterChange={changeFilter}
      onShownRowFieldsChange={changeFields}
      onTaskChange={(projectItemId, change) =>
        void taskChange(projectItemId, change)
      }
      onOpenItem={(projectItemId) => {
        window.location.assign(
          buildV2ProjectItemDetailPath({ pjcode, projectItemId }),
        );
      }}
      revision={revision}
    />
  );
};
