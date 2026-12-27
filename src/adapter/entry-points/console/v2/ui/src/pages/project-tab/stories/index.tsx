import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { dexieOpenLocalStore } from '../../../adapter/repository/dexieLocalStore';
import { buildV2ProjectItemDetailPath } from '../../../domain/ConsoleRoutePath';
import type { ProjectItem } from '../../../domain/ProjectItem';
import type { Story } from '../../../domain/Story';
import { createInMemoryClock } from '../../../usecase/inMemoryClock';
import type { PendingOperationDraft } from '../../../usecase/pendingOperationCreate';
import { StoryTabList } from './adapter/presentation/StoryTabList';
import { createReusableStoryTabLocalStore } from './adapter/repository/storyTabLocalStore';
import {
  readStoryTabPreference,
  writeStoryTabPreference,
} from './adapter/repository/storyTabPreferenceStorage';
import { storyTabStoryOperation } from './adapter/repository/storyTabStoryOperation';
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
  const preferenceStorage =
    typeof window === 'undefined' || window.localStorage === undefined
      ? {
          getItem: () => null,
          setItem: () => undefined,
          removeItem: () => undefined,
        }
      : window.localStorage;
  const state = useStoryTabScreen(pjcode, screenUrl);
  const [getLocalStore] = useState(() =>
    createReusableStoryTabLocalStore(dexieOpenLocalStore),
  );
  const [expandedStoryIds, setExpandedStoryIds] = useState<string[]>([]);
  const [viewState, setViewState] = useState(() =>
    readStoryTabViewState(window.location.search),
  );
  const [filter, setFilter] = useState<StoryTabFilter>(() => ({
    ...DEFAULT_STORY_TAB_FILTER,
    ...readStoryTabPreference(preferenceStorage),
  }));
  const [revision, setRevision] = useState(0);
  const [displayState, setDisplayState] = useState<{
    pjcode: string;
    stories: Story[];
    items: ProjectItem[];
  } | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);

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
        selectedStatuses: new URLSearchParams(window.location.search).has(
          'status',
        )
          ? viewState.selectedStatuses
          : current.selectedStatuses,
      })),
    [viewState],
  );

  if (state.kind === 'loading') return <p>Loading stories...</p>;
  if (state.kind === 'failed')
    return <p>{`Failed to load stories: ${state.message}`}</p>;

  const rows = buildStoryTabRows({
    stories:
      displayState?.pjcode === pjcode ? displayState.stories : state.stories,
    items: displayState?.pjcode === pjcode ? displayState.items : state.items,
    filter,
  });
  const summary = buildStoryTabSummary({
    stories:
      displayState?.pjcode === pjcode ? displayState.stories : state.stories,
    items: displayState?.pjcode === pjcode ? displayState.items : state.items,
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
    writeStoryTabPreference(preferenceStorage, next);
  };
  const storyOperation = async (draft: PendingOperationDraft) => {
    flushSync(() => setRevision((value) => value + 1));
    const store = await getLocalStore();
    const result = await storyTabStoryOperation({
      localStore: store.repositories,
      clock: createInMemoryClock(),
    })({ pjcode, screenUrl, draft });
    if (result.kind !== 'created')
      throw new Error('Could not create pending operation');
    setDisplayState({
      pjcode,
      stories: result.screen.stories,
      items: result.screen.items,
    });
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
      setError(undefined);
      setRevision((value) => value + 1);
      if (change.field === 'storyOptionId') {
        setFilter((current) => ({ ...current, hideArchived: false }));
      }
      setDisplayState((current) => {
        const items = (
          current?.pjcode === pjcode ? current.items : state.items
        ).map((item) => {
          if (item.projectItemId !== projectItemId) return item;
          switch (change.field) {
            case 'status':
              return { ...item, status: change.status };
            case 'storyOptionId':
              return { ...item, storyOptionId: change.storyOptionId };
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
        });
        return {
          pjcode,
          stories: current?.pjcode === pjcode ? current.stories : state.stories,
          items,
        };
      });
    });
    const store = await getLocalStore();
    const result = await storyTabTaskChange({
      localStore: store.repositories,
      clock: createInMemoryClock(),
      createOperationId: () => crypto.randomUUID(),
    })({ pjcode, screenUrl, projectItemId, change });
    if (result.kind === 'loaded') {
      setDisplayState({ pjcode, stories: result.stories, items: result.items });
    } else {
      setDisplayState(null);
      setError(result.message);
      setRevision((value) => value + 1);
    }
  };
  void revision;
  const statusOptionNames =
    state.project.statusOptions?.map((option) => option.name) ?? [];
  const projectNameWithOwner = state.project.nameWithOwner;
  return (
    <StoryTabList
      rows={rows}
      summary={summary}
      projectNameWithOwner={projectNameWithOwner}
      filter={filter}
      shownRowFields={viewState.shownRowFields}
      statusOptionNames={statusOptionNames}
      agentOptions={
        state.project.agentOptions?.filter(
          (option): option is typeof option & { agentOptionId: string } =>
            option.agentOptionId !== undefined,
        ) ?? []
      }
      storyOptions={(displayState?.pjcode === pjcode
        ? displayState.stories
        : state.stories
      ).map((story) => ({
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
      onStoryAdd={(storyName, color) =>
        storyOperation({
          operationId: crypto.randomUUID(),
          projectItemId: '',
          kind: 'StoryAdd',
          value: { storyName, color },
        })
      }
      onStoryRename={(storyOptionId, newName) =>
        storyOperation({
          operationId: crypto.randomUUID(),
          projectItemId: '',
          kind: 'StoryRename',
          value: { storyOptionId, newName },
        })
      }
      onStoryColor={(storyOptionId, newColor) =>
        storyOperation({
          operationId: crypto.randomUUID(),
          projectItemId: '',
          kind: 'StoryColor',
          value: { storyOptionId, newColor },
        })
      }
      onStoryDescription={(storyOptionId, description) =>
        storyOperation({
          operationId: crypto.randomUUID(),
          projectItemId: '',
          kind: 'StoryDescription',
          value: { storyOptionId, description },
        })
      }
      onStoryReorder={(storyOptionId, direction, targetStoryOptionId) =>
        storyOperation({
          operationId: crypto.randomUUID(),
          projectItemId: '',
          kind: 'StoryReorder',
          value: { storyOptionId, direction, targetStoryOptionId },
        })
      }
      onStoryDelete={(storyOptionId) =>
        storyOperation({
          operationId: crypto.randomUUID(),
          projectItemId: '',
          kind: 'DeleteStory',
          value: { storyOptionId },
        })
      }
      onStorySortByColor={() =>
        storyOperation({
          operationId: crypto.randomUUID(),
          projectItemId: '',
          kind: 'StorySortByColor',
          value: {},
        })
      }
      onCreateIssue={
        projectNameWithOwner !== undefined && projectNameWithOwner !== ''
          ? (storyName, title, body, agentOptionId, referenceUrl) =>
              storyOperation({
                operationId: crypto.randomUUID(),
                projectItemId: '',
                kind: 'CreateIssue',
                value: {
                  nameWithOwner: projectNameWithOwner,
                  title,
                  body,
                  storyName,
                  agentOptionId,
                  referenceUrl,
                },
              })
          : undefined
      }
      revision={revision}
      error={error}
    />
  );
};
