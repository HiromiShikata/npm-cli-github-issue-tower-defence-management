import type { ReactNode } from 'react';
import { Fragment, memo, useEffect, useRef, useState } from 'react';
import { useConsoleNow } from '../../hooks/useConsoleNow';
import { useConsoleProgressiveListRows } from '../../hooks/useConsoleProgressiveListRows';
import { useConsoleStoryRowLayoutReady } from '../../hooks/useConsoleStoryRowLayoutReady';
import { colorFromEnum } from '../../logic/colors';
import { computeConsoleStoryCounts } from '../../logic/consoleStoryCounts';
import { buildConsoleStoryRenderEntries } from '../../logic/consoleStoryHideFilters';
import {
  CONSOLE_STORY_ROW_FIELDS,
  type ConsoleStoryRowField,
} from '../../logic/consoleStoryRowFields';
import type { ConsoleStorySearchRenderEntry } from '../../logic/consoleStorySearch';
import { searchConsoleStoryRenderEntries } from '../../logic/consoleStorySearch';
import { resolveEffectiveConsoleStoryStatusSelection } from '../../logic/consoleStoryStatusSelection';
import { parseDependedIssueUrlsInput } from '../../logic/consoleStoryTaskPatch';
import { isConsoleStoryTaskReactivationPending } from '../../logic/consoleStoryTaskReactivationPending';
import type {
  ConsoleColor,
  ConsoleFieldOption,
  ConsoleListItem,
  ConsoleStoryEntry,
} from '../../logic/types';
import { ConsoleAgentSelectActions } from '../operations/ConsoleAgentSelectActions';
import { ConsoleFieldOptionSelect } from '../operations/ConsoleFieldOptionSelect';
import { ConsoleStorySelectActions } from '../operations/ConsoleStorySelectActions';
import { ConsoleToggleSwitch } from '../shared/ConsoleToggleSwitch';
import { ConsoleStoryColorSelectModalDialog } from './ConsoleStoryColorSelectModalDialog';
import { ConsoleStoryCountSummary } from './ConsoleStoryCountSummary';
import { ConsoleStoryCreateModalDialog } from './ConsoleStoryCreateModalDialog';
import { ConsoleStoryDeleteModalDialog } from './ConsoleStoryDeleteModalDialog';
import { ConsoleStoryDescriptionModalDialog } from './ConsoleStoryDescriptionModalDialog';
import { ConsoleStoryRenameModalDialog } from './ConsoleStoryRenameModalDialog';
import { ConsoleStoryRowFieldToggles } from './ConsoleStoryRowFieldToggles';
import { ConsoleStorySearchInput } from './ConsoleStorySearchInput';
import { ConsoleStorySortByColorButton } from './ConsoleStorySortByColorButton';
import { ConsoleStoryStatusFilter } from './ConsoleStoryStatusFilter';
import { ConsoleStoryTaskCreateModalDialog } from './ConsoleStoryTaskCreateModalDialog';

type RowReorderState = {
  inProgress: boolean;
  error: string | null;
};

export type ConsoleStoryTaskActions = {
  onSetStory: (
    item: ConsoleListItem,
    option: ConsoleFieldOption,
  ) => Promise<void>;
  onSetAgent: (
    item: ConsoleListItem,
    option: ConsoleFieldOption,
  ) => Promise<void>;
  onSetStatus: (
    item: ConsoleListItem,
    option: ConsoleFieldOption,
  ) => Promise<void>;
  onSetDependedIssueUrl: (
    item: ConsoleListItem,
    dependedIssueUrl: string,
  ) => Promise<void>;
  onSetNextActionDate: (
    item: ConsoleListItem,
    nextActionDate: string,
  ) => Promise<void>;
  onSetNextActionHour: (
    item: ConsoleListItem,
    nextActionHour: number | null,
  ) => Promise<void>;
};

type StoryTaskListProps = {
  items: ConsoleListItem[];
  storyOptions: ConsoleFieldOption[];
  currentStoryOptionId: string;
  agentOptions: ConsoleFieldOption[];
  statusOptions: ConsoleFieldOption[];
  hiddenRowFields: ConsoleStoryRowField[];
  onOpenItem: (item: ConsoleListItem) => void;
  actions: ConsoleStoryTaskActions;
  now?: number;
};

type StoryTaskRowProps = Omit<StoryTaskListProps, 'items'> & {
  item: ConsoleListItem;
};

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, hour) => hour);
const EMPTY_STORY_FIELD_OPTIONS: ConsoleFieldOption[] = [];

const isRowFieldShown = (
  hiddenRowFields: ConsoleStoryRowField[],
  field: ConsoleStoryRowField,
): boolean => !hiddenRowFields.includes(field);

const toDateInputValue = (value: string | null): string =>
  value === null ? '' : value.slice(0, 10);

const isCompleteIsoDate = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));

const toErrorMessage = (caught: unknown): string =>
  caught instanceof Error ? caught.message : String(caught);

type StoryVisibilityToggleProps = {
  label: string;
  checked: boolean;
  onChange: () => void;
};

const StoryVisibilityToggle = ({
  label,
  checked,
  onChange,
}: StoryVisibilityToggleProps) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
    <span style={{ fontSize: '0.875rem', color: '#c9d1d9' }}>{label}</span>
    <ConsoleToggleSwitch
      checked={checked}
      ariaLabel={label}
      onChange={() => onChange()}
    />
  </div>
);

const StoryTaskRowContent = ({
  item,
  storyOptions,
  currentStoryOptionId,
  agentOptions,
  statusOptions,
  hiddenRowFields,
  onOpenItem,
  actions,
  now,
  clockNow,
}: StoryTaskRowProps & { clockNow: number }) => {
  const [changePending, setChangePending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  const runChange = (change: () => Promise<void>) => {
    setChangePending(true);
    setError(null);
    change().then(
      () => setChangePending(false),
      (caught: unknown) => {
        setChangePending(false);
        setError(toErrorMessage(caught));
        setRevision((current) => current + 1);
      },
    );
  };

  const dependedIssueUrlsText = item.dependedIssueUrls.join(', ');
  const currentStatusOption =
    statusOptions.find((option) => option.name === item.status) ?? null;

  const commitDependedIssueUrls = (value: string) => {
    const urls = parseDependedIssueUrlsInput(value);
    if (urls.join(', ') === dependedIssueUrlsText) {
      return;
    }
    runChange(() => actions.onSetDependedIssueUrl(item, urls.join(', ')));
  };

  const storedDateValue = toDateInputValue(item.nextActionDate);

  // The date input is a draft: a partial, empty, or unchanged value is never
  // sent. Only a complete YYYY-MM-DD different from the stored date commits.
  const commitNextActionDate = (input: HTMLInputElement) => {
    const draft = input.value;
    if (draft === storedDateValue) {
      return;
    }
    if (!isCompleteIsoDate(draft)) {
      input.value = storedDateValue;
      return;
    }
    runChange(() => actions.onSetNextActionDate(item, draft));
  };

  const rowFieldElements: Record<ConsoleStoryRowField, ReactNode> = {
    story: (
      <ConsoleStorySelectActions
        key={`story-${revision}`}
        storyOptions={storyOptions}
        currentStoryName={null}
        currentStoryOptionId={currentStoryOptionId}
        onSetStory={(option) =>
          runChange(() => actions.onSetStory(item, option))
        }
        disabled={changePending}
      />
    ),
    status: (
      <div
        key={`status-${revision}`}
        className="console-op-group console-story-task-field"
      >
        <ConsoleFieldOptionSelect
          className="console-story-task-status-select"
          ariaLabel="Set status"
          placeholder="— status —"
          currentOption={currentStatusOption}
          options={statusOptions}
          onSelect={(option) =>
            runChange(() => actions.onSetStatus(item, option))
          }
          disabled={changePending}
        />
      </div>
    ),
    dependedIssueUrl: (
      <input
        key={`depended-${dependedIssueUrlsText}-${revision}`}
        type="text"
        className="console-story-task-depended-input"
        aria-label="Set depended issue URL"
        placeholder="Depended issue URL"
        defaultValue={dependedIssueUrlsText}
        disabled={changePending}
        onBlur={(event) => commitDependedIssueUrls(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
    ),
    nextActionDate: (
      <>
        <input
          key={`date-${storedDateValue}-${revision}`}
          type="date"
          className="console-story-task-date-input"
          aria-label="Set next action date"
          defaultValue={storedDateValue}
          disabled={changePending}
          onBlur={(event) => commitNextActionDate(event.currentTarget)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
        />
        {item.nextActionDate !== null && (
          <button
            type="button"
            className="console-story-task-date-clear"
            aria-label="Clear next action date"
            disabled={changePending}
            onClick={() =>
              runChange(() => actions.onSetNextActionDate(item, ''))
            }
          >
            Clear
          </button>
        )}
      </>
    ),
    nextActionHour: (
      <select
        className="console-story-task-hour-select"
        aria-label="Set next action hour"
        value={item.nextActionHour === null ? '' : String(item.nextActionHour)}
        disabled={changePending}
        onChange={(event) => {
          const next = event.target.value;
          const current =
            item.nextActionHour === null ? '' : String(item.nextActionHour);
          if (next === current) {
            return;
          }
          runChange(() =>
            actions.onSetNextActionHour(
              item,
              next === '' ? null : Number(next),
            ),
          );
        }}
      >
        <option value="">— hour —</option>
        {HOUR_OPTIONS.map((hour) => (
          <option key={hour} value={String(hour)}>
            {String(hour).padStart(2, '0')}:00
          </option>
        ))}
      </select>
    ),
    agent: (
      <div key={`agent-${revision}`} className="console-story-task-field">
        <ConsoleAgentSelectActions
          agentOptions={agentOptions}
          currentAgentName={item.agent}
          currentAgentOptionId={item.agentOptionId ?? null}
          onSetAgent={(option) =>
            runChange(() => actions.onSetAgent(item, option))
          }
          disabled={changePending}
        />
      </div>
    ),
  };

  const pending = isConsoleStoryTaskReactivationPending(
    item,
    new Date(now ?? clockNow),
  );

  return (
    <li
      className={`console-story-task-row${pending ? ' console-story-task-row--reactivation-pending' : ''}`}
    >
      <button
        type="button"
        className="console-story-task-title"
        onClick={() => onOpenItem(item)}
      >
        {item.title}
      </button>
      <div className="console-story-task-ops">
        {CONSOLE_STORY_ROW_FIELDS.map((field) =>
          isRowFieldShown(hiddenRowFields, field) ? (
            <Fragment key={field}>{rowFieldElements[field]}</Fragment>
          ) : null,
        )}
      </div>
      {error !== null && (
        <p role="alert" className="console-list-error console-story-task-error">
          {error}
        </p>
      )}
    </li>
  );
};

const StoryTaskRowLive = (props: StoryTaskRowProps) => {
  const clockNow = useConsoleNow(
    props.item.nextActionDate !== null || props.item.nextActionHour !== null,
  );
  return <StoryTaskRowContent {...props} clockNow={clockNow} />;
};

const StoryTaskRow = (props: StoryTaskRowProps) =>
  props.now === undefined ? (
    <StoryTaskRowLive {...props} />
  ) : (
    <StoryTaskRowContent {...props} clockNow={props.now} />
  );

const StoryTaskList = ({
  items,
  storyOptions,
  currentStoryOptionId,
  agentOptions,
  statusOptions,
  hiddenRowFields,
  onOpenItem,
  actions,
  now,
}: StoryTaskListProps) => (
  <ul className="console-story-task-list console-story-task-list-content-visibility">
    {items.map((item) => (
      <StoryTaskRow
        key={item.url}
        item={item}
        storyOptions={storyOptions}
        currentStoryOptionId={currentStoryOptionId}
        agentOptions={agentOptions}
        statusOptions={statusOptions}
        hiddenRowFields={hiddenRowFields}
        onOpenItem={onOpenItem}
        actions={actions}
        now={now}
      />
    ))}
  </ul>
);

type ConsoleStoryRowsProps = {
  visibleStories: ConsoleStorySearchRenderEntry[];
  effectiveSearchQuery: string;
  expandedTasksOptionId: string | null;
  manualSearchExpansion: { query: string; overrides: Record<string, boolean> };
  optimisticColors: Record<string, ConsoleColor>;
  colorChangeInFlight: string | null;
  colorErrors: Record<string, string>;
  storyWriteInFlight: boolean;
  optimisticStoryOptionIds?: Set<string>;
  overflowMenuOpenId: string | null;
  storyFieldOptions: ConsoleFieldOption[];
  agentOptions: ConsoleFieldOption[];
  statusFieldOptions: ConsoleFieldOption[];
  hiddenRowFields: ConsoleStoryRowField[];
  taskActions: ConsoleStoryTaskActions;
  now?: number;
  onOpenItem: (item: ConsoleListItem) => void;
  getRowReorderState: (id: string) => RowReorderState;
  onReorder: (
    storyOptionId: string,
    direction: 'up' | 'down',
    targetStoryOptionId?: string,
  ) => void;
  onToggleTasks: (storyOptionId: string, isTasksExpanded: boolean) => void;
  onToggleTaskCreate: (storyOptionId: string) => void;
  onToggleOverflowMenu: (storyOptionId: string, isOpen: boolean) => void;
  onOpenColorPicker: (storyOptionId: string) => void;
  onOpenRename: (storyOptionId: string) => void;
  onOpenDescriptionEdit: (storyOptionId: string) => void;
  onOpenDeleteConfirm: (storyOptionId: string) => void;
};

type ConsoleStoryRowProps = {
  entry: ConsoleStorySearchRenderEntry['entry'];
  visibleItems: ConsoleListItem[] | null;
  badgeCount: number;
  displayColor: ConsoleColor;
  isFirst: boolean;
  isLast: boolean;
  isTasksExpanded: boolean;
  isOverflowOpen: boolean;
  reorderInProgress: boolean;
  reorderError: string | null;
  colorError: string | null;
  isColorChangeInFlight: boolean;
  storyWriteInFlight: boolean;
  isOptimisticStory: boolean;
  storyFieldOptions: ConsoleFieldOption[];
  agentOptions: ConsoleFieldOption[];
  statusFieldOptions: ConsoleFieldOption[];
  hiddenRowFields: ConsoleStoryRowField[];
  now?: number;
  handlers: ConsoleStoryRowHandlers;
};

type ConsoleStoryRowHandlers = {
  onOpenItem: (item: ConsoleListItem) => void;
  taskActions: ConsoleStoryTaskActions;
  onReorder: (storyOptionId: string, direction: 'up' | 'down') => void;
  onToggleTasks: (storyOptionId: string, isTasksExpanded: boolean) => void;
  onToggleTaskCreate: (storyOptionId: string) => void;
  onToggleOverflowMenu: (storyOptionId: string, isOpen: boolean) => void;
  onOpenColorPicker: (storyOptionId: string) => void;
  onOpenRename: (storyOptionId: string) => void;
  onOpenDescriptionEdit: (storyOptionId: string) => void;
  onOpenDeleteConfirm: (storyOptionId: string) => void;
};

const areConsoleFieldOptionsEqual = (
  left: ConsoleFieldOption[],
  right: ConsoleFieldOption[],
): boolean =>
  left.length === right.length &&
  left.every(
    (option, index) =>
      option.id === right[index]?.id &&
      option.name === right[index]?.name &&
      option.color === right[index]?.color,
  );

const areConsoleListItemsEqual = (
  left: ConsoleListItem[] | null,
  right: ConsoleListItem[] | null,
): boolean =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.length === right.length &&
    left.every(
      (item, index) => JSON.stringify(item) === JSON.stringify(right[index]),
    ));

const areConsoleStoryRowsEqual = (
  left: ConsoleStoryRowProps,
  right: ConsoleStoryRowProps,
): boolean => {
  return (
    left.entry === right.entry &&
    left.handlers === right.handlers &&
    areConsoleListItemsEqual(left.visibleItems, right.visibleItems) &&
    left.badgeCount === right.badgeCount &&
    left.displayColor === right.displayColor &&
    left.isFirst === right.isFirst &&
    left.isLast === right.isLast &&
    left.isTasksExpanded === right.isTasksExpanded &&
    left.isOverflowOpen === right.isOverflowOpen &&
    left.reorderInProgress === right.reorderInProgress &&
    left.reorderError === right.reorderError &&
    left.colorError === right.colorError &&
    left.isColorChangeInFlight === right.isColorChangeInFlight &&
    left.storyWriteInFlight === right.storyWriteInFlight &&
    left.isOptimisticStory === right.isOptimisticStory &&
    areConsoleFieldOptionsEqual(
      left.storyFieldOptions,
      right.storyFieldOptions,
    ) &&
    areConsoleFieldOptionsEqual(left.agentOptions, right.agentOptions) &&
    areConsoleFieldOptionsEqual(
      left.statusFieldOptions,
      right.statusFieldOptions,
    ) &&
    left.hiddenRowFields === right.hiddenRowFields &&
    left.now === right.now
  );
};

const ConsoleStoryRow = memo(
  ({
    entry,
    visibleItems,
    badgeCount,
    displayColor,
    isFirst,
    isLast,
    isTasksExpanded,
    isOverflowOpen,
    reorderInProgress,
    reorderError,
    colorError,
    isColorChangeInFlight,
    storyWriteInFlight,
    isOptimisticStory,
    storyFieldOptions,
    agentOptions,
    statusFieldOptions,
    hiddenRowFields,
    now,
    handlers,
  }: ConsoleStoryRowProps) => {
    const palette = colorFromEnum(displayColor);
    const description = entry.description ?? '';
    const rowRef = useConsoleStoryRowLayoutReady(
      `${isTasksExpanded}:${visibleItems?.length ?? 0}:${isOverflowOpen}:${description}:${reorderError ?? ''}:${colorError ?? ''}:${hiddenRowFields.join(',')}`,
    );
    return (
      <li ref={rowRef} className="console-story-list-row">
        <div className="console-story-list-row-main">
          <button
            type="button"
            className="console-story-name-toggle"
            style={{ cursor: 'pointer' }}
            onClick={() =>
              handlers.onToggleTasks(entry.storyOptionId, isTasksExpanded)
            }
          >
            <span
              className="console-storytag"
              style={{ color: palette.fg, borderColor: palette.border }}
            >
              <span
                className="console-story-dot"
                style={{ backgroundColor: palette.dot }}
              />
              {entry.storyName}
            </span>
          </button>
          <span className="console-story-count">{badgeCount}</span>
          <button
            type="button"
            className="console-story-chevron"
            aria-label={isTasksExpanded ? 'Hide tasks' : 'Show tasks'}
            onClick={() =>
              handlers.onToggleTasks(entry.storyOptionId, isTasksExpanded)
            }
          >
            {isTasksExpanded ? '▼' : '▶'}
          </button>
          <button
            type="button"
            className="console-op-button"
            onClick={() => handlers.onToggleTaskCreate(entry.storyOptionId)}
          >
            + Add task
          </button>
          <button
            type="button"
            className="console-op-button"
            aria-label="Move up"
            disabled={
              isFirst ||
              reorderInProgress ||
              storyWriteInFlight ||
              isOptimisticStory
            }
            onClick={() => handlers.onReorder(entry.storyOptionId, 'up')}
          >
            ↑
          </button>
          <button
            type="button"
            className="console-op-button"
            aria-label="Move down"
            disabled={
              isLast ||
              reorderInProgress ||
              storyWriteInFlight ||
              isOptimisticStory
            }
            onClick={() => handlers.onReorder(entry.storyOptionId, 'down')}
          >
            ↓
          </button>
          <div className="console-story-overflow-container">
            <button
              type="button"
              className="console-story-overflow-btn"
              aria-label="More options"
              aria-haspopup="menu"
              aria-expanded={isOverflowOpen}
              onClick={() =>
                handlers.onToggleOverflowMenu(
                  entry.storyOptionId,
                  isOverflowOpen,
                )
              }
            >
              ⋯
            </button>
            {isOverflowOpen && (
              <div role="menu" className="console-story-overflow-menu">
                <button
                  type="button"
                  role="menuitem"
                  className="console-story-overflow-option"
                  disabled={isColorChangeInFlight || isOptimisticStory}
                  onClick={() =>
                    handlers.onOpenColorPicker(entry.storyOptionId)
                  }
                >
                  Change color
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="console-story-overflow-option"
                  disabled={storyWriteInFlight || isOptimisticStory}
                  onClick={() => handlers.onOpenRename(entry.storyOptionId)}
                >
                  Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="console-story-overflow-option"
                  disabled={storyWriteInFlight || isOptimisticStory}
                  onClick={() =>
                    handlers.onOpenDescriptionEdit(entry.storyOptionId)
                  }
                >
                  Edit description
                </button>
                <hr className="console-story-overflow-separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="console-story-overflow-option console-story-overflow-option--danger"
                  disabled={storyWriteInFlight || isOptimisticStory}
                  onClick={() =>
                    handlers.onOpenDeleteConfirm(entry.storyOptionId)
                  }
                >
                  Delete story
                </button>
              </div>
            )}
          </div>
        </div>
        {description !== '' && (
          <p className="console-story-description">{description}</p>
        )}
        {visibleItems !== null && (
          <StoryTaskList
            items={visibleItems}
            storyOptions={storyFieldOptions}
            currentStoryOptionId={entry.storyOptionId}
            agentOptions={agentOptions}
            statusOptions={statusFieldOptions}
            hiddenRowFields={hiddenRowFields}
            onOpenItem={handlers.onOpenItem}
            actions={handlers.taskActions}
            now={now}
          />
        )}
        {reorderError !== null && (
          <p role="alert" className="console-list-error">
            {reorderError}
          </p>
        )}
        {colorError !== null && (
          <p role="alert" className="console-list-error">
            {colorError}
          </p>
        )}
      </li>
    );
  },
  areConsoleStoryRowsEqual,
);

const ConsoleStoryRows = ({
  visibleStories,
  effectiveSearchQuery,
  expandedTasksOptionId,
  manualSearchExpansion,
  optimisticColors,
  colorChangeInFlight,
  colorErrors,
  storyWriteInFlight,
  optimisticStoryOptionIds,
  overflowMenuOpenId,
  storyFieldOptions,
  agentOptions,
  statusFieldOptions,
  hiddenRowFields,
  taskActions,
  now,
  onOpenItem,
  getRowReorderState,
  onReorder,
  onToggleTasks,
  onToggleTaskCreate,
  onToggleOverflowMenu,
  onOpenColorPicker,
  onOpenRename,
  onOpenDescriptionEdit,
  onOpenDeleteConfirm,
}: ConsoleStoryRowsProps) => {
  const renderedStories = useConsoleProgressiveListRows(visibleStories);
  const visibleStoryIndexes = new Map(
    visibleStories.map((story, index) => [story, index]),
  );
  const latestPropsRef = useRef({
    visibleStories,
    onOpenItem,
    taskActions,
    onReorder,
    onToggleTasks,
    onToggleTaskCreate,
    onToggleOverflowMenu,
    onOpenColorPicker,
    onOpenRename,
    onOpenDescriptionEdit,
    onOpenDeleteConfirm,
  });
  latestPropsRef.current = {
    visibleStories,
    onOpenItem,
    taskActions,
    onReorder,
    onToggleTasks,
    onToggleTaskCreate,
    onToggleOverflowMenu,
    onOpenColorPicker,
    onOpenRename,
    onOpenDescriptionEdit,
    onOpenDeleteConfirm,
  };

  const [handlers] = useState<ConsoleStoryRowHandlers>(() => ({
    onOpenItem: (item: ConsoleListItem) =>
      latestPropsRef.current.onOpenItem(item),
    taskActions: {
      onSetStory: (
        ...args: Parameters<ConsoleStoryTaskActions['onSetStory']>
      ) => latestPropsRef.current.taskActions.onSetStory(...args),
      onSetAgent: (
        ...args: Parameters<ConsoleStoryTaskActions['onSetAgent']>
      ) => latestPropsRef.current.taskActions.onSetAgent(...args),
      onSetStatus: (
        ...args: Parameters<ConsoleStoryTaskActions['onSetStatus']>
      ) => latestPropsRef.current.taskActions.onSetStatus(...args),
      onSetDependedIssueUrl: (
        ...args: Parameters<ConsoleStoryTaskActions['onSetDependedIssueUrl']>
      ) => latestPropsRef.current.taskActions.onSetDependedIssueUrl(...args),
      onSetNextActionDate: (
        ...args: Parameters<ConsoleStoryTaskActions['onSetNextActionDate']>
      ) => latestPropsRef.current.taskActions.onSetNextActionDate(...args),
      onSetNextActionHour: (
        ...args: Parameters<ConsoleStoryTaskActions['onSetNextActionHour']>
      ) => latestPropsRef.current.taskActions.onSetNextActionHour(...args),
    },
    onReorder: (storyOptionId: string, direction: 'up' | 'down') => {
      const stories = latestPropsRef.current.visibleStories;
      const index = stories.findIndex(
        (renderEntry) => renderEntry.entry.storyOptionId === storyOptionId,
      );
      const targetStoryOptionId =
        stories[index + (direction === 'up' ? -1 : 1)]?.entry.storyOptionId;
      latestPropsRef.current.onReorder(
        storyOptionId,
        direction,
        targetStoryOptionId,
      );
    },
    onToggleTasks: (storyOptionId: string, isTasksExpanded: boolean) =>
      latestPropsRef.current.onToggleTasks(storyOptionId, isTasksExpanded),
    onToggleTaskCreate: (storyOptionId: string) =>
      latestPropsRef.current.onToggleTaskCreate(storyOptionId),
    onToggleOverflowMenu: (storyOptionId: string, isOpen: boolean) =>
      latestPropsRef.current.onToggleOverflowMenu(storyOptionId, isOpen),
    onOpenColorPicker: (storyOptionId: string) =>
      latestPropsRef.current.onOpenColorPicker(storyOptionId),
    onOpenRename: (storyOptionId: string) =>
      latestPropsRef.current.onOpenRename(storyOptionId),
    onOpenDescriptionEdit: (storyOptionId: string) =>
      latestPropsRef.current.onOpenDescriptionEdit(storyOptionId),
    onOpenDeleteConfirm: (storyOptionId: string) =>
      latestPropsRef.current.onOpenDeleteConfirm(storyOptionId),
  }));

  return (
    <ul className="console-story-list">
      {renderedStories.map((renderEntry) => {
        const index = visibleStoryIndexes.get(renderEntry);
        const { entry, visibleItems, badgeCount, expandedBySearch } =
          renderEntry;
        const displayColor =
          optimisticColors[entry.storyOptionId] ?? entry.color;
        const reorderState = getRowReorderState(entry.storyOptionId);
        const searchOverride =
          manualSearchExpansion.query === effectiveSearchQuery
            ? manualSearchExpansion.overrides[entry.storyOptionId]
            : undefined;
        const isTasksExpanded =
          effectiveSearchQuery === ''
            ? expandedTasksOptionId === entry.storyOptionId
            : (searchOverride ?? expandedBySearch);
        return (
          <ConsoleStoryRow
            key={entry.storyOptionId}
            entry={entry}
            visibleItems={isTasksExpanded ? visibleItems : null}
            badgeCount={badgeCount}
            displayColor={displayColor}
            isFirst={index === 0}
            isLast={index === visibleStories.length - 1}
            isTasksExpanded={isTasksExpanded}
            isOverflowOpen={overflowMenuOpenId === entry.storyOptionId}
            reorderInProgress={reorderState.inProgress}
            reorderError={reorderState.error}
            colorError={colorErrors[entry.storyOptionId] ?? null}
            isColorChangeInFlight={colorChangeInFlight === entry.storyOptionId}
            storyWriteInFlight={storyWriteInFlight}
            isOptimisticStory={
              optimisticStoryOptionIds?.has(entry.storyOptionId) === true
            }
            storyFieldOptions={
              isTasksExpanded ? storyFieldOptions : EMPTY_STORY_FIELD_OPTIONS
            }
            agentOptions={agentOptions}
            statusFieldOptions={statusFieldOptions}
            hiddenRowFields={hiddenRowFields}
            now={now}
            handlers={handlers}
          />
        );
      })}
    </ul>
  );
};
export type ConsoleStoryListProps = {
  stories: ConsoleStoryEntry[];
  isLoading: boolean;
  error: string | null;
  hideArchived: boolean;
  showDone: boolean;
  onCreateIssue: (storyName: string, title: string) => Promise<void>;
  onAddStory: (storyName: string, color: ConsoleColor) => Promise<void>;
  onSelectColor: (storyOptionId: string, newColor: ConsoleColor) => void;
  onToggleHideArchived: () => void;
  hideTriggered: boolean;
  hideEmptyStories: boolean;
  onToggleHideTriggered: () => void;
  onToggleHideEmptyStories: () => void;
  onReorderStory: (
    storyOptionId: string,
    direction: 'up' | 'down',
    targetStoryOptionId?: string,
  ) => Promise<void>;
  onSortStoriesByColor: () => Promise<void>;
  onDeleteStory: (storyOptionId: string) => Promise<void>;
  onRenameStory: (storyOptionId: string, newName: string) => Promise<void>;
  onUpdateDescription: (
    storyOptionId: string,
    newDescription: string,
  ) => Promise<void>;
  onStoryTaskCreateEdit?: (storyName: string, title: string) => void;
  optimisticColors: Record<string, ConsoleColor>;
  colorChangeInFlight: string | null;
  colorErrors: Record<string, string>;
  onOpenItem: (item: ConsoleListItem) => void;
  selectedStatuses?: string[];
  statusOptionNames?: string[];
  isStatusSelectionDefault?: boolean;
  onToggleStatus?: (status: string) => void;
  onClearStatuses?: () => void;
  agentOptions: ConsoleFieldOption[];
  statusFieldOptions: ConsoleFieldOption[];
  hiddenRowFields: ConsoleStoryRowField[];
  onToggleRowField: (field: ConsoleStoryRowField) => void;
  taskActions: ConsoleStoryTaskActions;
  storyWriteInFlight?: boolean;
  optimisticStoryOptionIds?: Set<string>;
  now?: number;
  searchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
};

type StoryDeleteState = {
  isDeleting: boolean;
  error: string | null;
};

export const ConsoleStoryList = ({
  stories,
  isLoading,
  error,
  hideArchived,
  showDone,
  onCreateIssue,
  onAddStory,
  onSelectColor,
  onToggleHideArchived,
  hideTriggered,
  hideEmptyStories,
  onToggleHideTriggered,
  onToggleHideEmptyStories,
  onReorderStory,
  onSortStoriesByColor,
  onDeleteStory,
  onRenameStory,
  onUpdateDescription,
  onStoryTaskCreateEdit,
  optimisticColors,
  colorChangeInFlight,
  colorErrors,
  onOpenItem,
  selectedStatuses = [],
  statusOptionNames = [],
  isStatusSelectionDefault = false,
  onToggleStatus,
  onClearStatuses,
  agentOptions,
  statusFieldOptions,
  hiddenRowFields,
  onToggleRowField,
  taskActions,
  storyWriteInFlight = false,
  optimisticStoryOptionIds,
  now,
  searchQuery = '',
  onSearchQueryChange,
}: ConsoleStoryListProps) => {
  const [taskCreateDialogId, setTaskCreateDialogId] = useState<string | null>(
    null,
  );
  const [storyCreateDialogOpen, setStoryCreateDialogOpen] = useState(false);
  const [colorPickerOptionId, setColorPickerOptionId] = useState<string | null>(
    null,
  );
  const [expandedTasksOptionId, setExpandedTasksOptionId] = useState<
    string | null
  >(null);
  const [manualSearchExpansion, setManualSearchExpansion] = useState<{
    query: string;
    overrides: Record<string, boolean>;
  }>({ query: '', overrides: {} });
  const [deleteConfirmOptionId, setDeleteConfirmOptionId] = useState<
    string | null
  >(null);
  const [deleteStates, setDeleteStates] = useState<
    Record<string, StoryDeleteState>
  >({});
  const [renameOptionId, setRenameOptionId] = useState<string | null>(null);
  const [descriptionEditOptionId, setDescriptionEditOptionId] = useState<
    string | null
  >(null);
  const [rowReorderStates, setRowReorderStates] = useState<
    Record<string, RowReorderState>
  >({});
  const [sortByColorState, setSortByColorState] = useState<RowReorderState>({
    inProgress: false,
    error: null,
  });
  const [overflowMenuOpenId, setOverflowMenuOpenId] = useState<string | null>(
    null,
  );

  useEffect(() => {
    if (overflowMenuOpenId === null) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Element;
      if (
        !target.closest('.console-story-overflow-menu') &&
        !target.closest('.console-story-overflow-btn')
      ) {
        setOverflowMenuOpenId(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [overflowMenuOpenId]);

  const getRowReorderState = (id: string): RowReorderState =>
    rowReorderStates[id] ?? { inProgress: false, error: null };

  const handleReorder = async (
    storyOptionId: string,
    direction: 'up' | 'down',
    targetStoryOptionId?: string,
  ): Promise<void> => {
    setRowReorderStates((prev) => ({
      ...prev,
      [storyOptionId]: { inProgress: true, error: null },
    }));
    try {
      await onReorderStory(storyOptionId, direction, targetStoryOptionId);
      setRowReorderStates((prev) => ({
        ...prev,
        [storyOptionId]: { inProgress: false, error: null },
      }));
    } catch (err) {
      setRowReorderStates((prev) => ({
        ...prev,
        [storyOptionId]: {
          inProgress: false,
          error: err instanceof Error ? err.message : String(err),
        },
      }));
    }
  };

  const handleSortStoriesByColor = async (): Promise<void> => {
    setSortByColorState({ inProgress: true, error: null });
    try {
      await onSortStoriesByColor();
      setSortByColorState({ inProgress: false, error: null });
    } catch (err) {
      setSortByColorState({
        inProgress: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  if (error !== null) {
    return (
      <p role="alert" className="console-list-message console-list-error">
        Failed to load stories: {error}
      </p>
    );
  }

  if (isLoading) {
    return <p className="console-list-message">Loading stories...</p>;
  }

  const handleDeleteConfirm = async (storyOptionId: string): Promise<void> => {
    setDeleteStates((prev) => ({
      ...prev,
      [storyOptionId]: { isDeleting: true, error: null },
    }));
    try {
      await onDeleteStory(storyOptionId);
      setDeleteConfirmOptionId(null);
      setDeleteStates((prev) => ({
        ...prev,
        [storyOptionId]: { isDeleting: false, error: null },
      }));
    } catch (err) {
      setDeleteStates((prev) => ({
        ...prev,
        [storyOptionId]: {
          isDeleting: false,
          error: err instanceof Error ? err.message : String(err),
        },
      }));
    }
  };

  const effectiveStatusSelection = isStatusSelectionDefault
    ? []
    : resolveEffectiveConsoleStoryStatusSelection(
        selectedStatuses,
        statusOptionNames,
      );
  const archiveVisibleStories = stories.filter(
    (entry) => !hideArchived || entry.color !== 'GRAY',
  );
  const filteredStories = buildConsoleStoryRenderEntries({
    stories: archiveVisibleStories,
    effectiveStatusSelection,
    showDone,
    hideTriggered,
    hideEmptyStories,
  });
  const effectiveSearchQuery =
    onSearchQueryChange === undefined ? '' : searchQuery;
  const visibleStories = searchConsoleStoryRenderEntries({
    entries: filteredStories,
    query: effectiveSearchQuery,
    hideEmptyStories,
  });

  const storyCounts = computeConsoleStoryCounts({
    allStories: stories,
    showDone,
    displayedStories: visibleStories,
  });

  const taskCreateEntry =
    taskCreateDialogId !== null
      ? (stories.find((s) => s.storyOptionId === taskCreateDialogId) ?? null)
      : null;
  const colorPickerEntry =
    colorPickerOptionId !== null
      ? (stories.find((s) => s.storyOptionId === colorPickerOptionId) ?? null)
      : null;
  const deleteEntry =
    deleteConfirmOptionId !== null
      ? (stories.find((s) => s.storyOptionId === deleteConfirmOptionId) ?? null)
      : null;
  const activeDeleteState =
    deleteConfirmOptionId !== null
      ? (deleteStates[deleteConfirmOptionId] ?? {
          isDeleting: false,
          error: null,
        })
      : { isDeleting: false, error: null };
  const renameEntry =
    renameOptionId !== null
      ? (stories.find((s) => s.storyOptionId === renameOptionId) ?? null)
      : null;
  const descriptionEntry =
    descriptionEditOptionId !== null
      ? (stories.find((s) => s.storyOptionId === descriptionEditOptionId) ??
        null)
      : null;
  const storyFieldOptions: ConsoleFieldOption[] = archiveVisibleStories.map(
    (entry) => ({
      id: entry.storyOptionId,
      name: entry.storyName,
      color: entry.color,
    }),
  );

  return (
    <div className="console-story-list-container">
      <div className="console-story-filter-bar">
        {statusOptionNames.length > 0 &&
          onToggleStatus !== undefined &&
          onClearStatuses !== undefined && (
            <ConsoleStoryStatusFilter
              statusNames={statusOptionNames}
              selectedStatuses={selectedStatuses}
              onToggleStatus={onToggleStatus}
              onClearStatuses={onClearStatuses}
            />
          )}
        <ConsoleStoryRowFieldToggles
          hiddenFields={hiddenRowFields}
          onToggle={onToggleRowField}
        />
        {onSearchQueryChange !== undefined && (
          <ConsoleStorySearchInput
            value={searchQuery}
            onChange={onSearchQueryChange}
          />
        )}
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 16,
          rowGap: 8,
        }}
      >
        <ConsoleStoryCountSummary counts={storyCounts} />
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 16,
            rowGap: 8,
            marginLeft: 'auto',
          }}
        >
          <StoryVisibilityToggle
            label="Hide archived"
            checked={hideArchived}
            onChange={onToggleHideArchived}
          />
          <StoryVisibilityToggle
            label="Hide triggered"
            checked={hideTriggered}
            onChange={onToggleHideTriggered}
          />
          <StoryVisibilityToggle
            label="Hide empty"
            checked={hideEmptyStories}
            onChange={onToggleHideEmptyStories}
          />
          <ConsoleStorySortByColorButton
            inProgress={sortByColorState.inProgress || storyWriteInFlight}
            saving={storyWriteInFlight}
            error={sortByColorState.error}
            onSortByColor={() => void handleSortStoriesByColor()}
          />
        </div>
      </div>
      {visibleStories.length === 0 ? (
        <p className="console-list-empty">No active stories</p>
      ) : (
        <ConsoleStoryRows
          visibleStories={visibleStories}
          effectiveSearchQuery={effectiveSearchQuery}
          expandedTasksOptionId={expandedTasksOptionId}
          manualSearchExpansion={manualSearchExpansion}
          optimisticColors={optimisticColors}
          colorChangeInFlight={colorChangeInFlight}
          colorErrors={colorErrors}
          storyWriteInFlight={storyWriteInFlight}
          optimisticStoryOptionIds={optimisticStoryOptionIds}
          overflowMenuOpenId={overflowMenuOpenId}
          storyFieldOptions={storyFieldOptions}
          agentOptions={agentOptions}
          statusFieldOptions={statusFieldOptions}
          hiddenRowFields={hiddenRowFields}
          taskActions={taskActions}
          now={now}
          onOpenItem={onOpenItem}
          getRowReorderState={getRowReorderState}
          onReorder={(storyOptionId, direction, targetStoryOptionId) =>
            void handleReorder(storyOptionId, direction, targetStoryOptionId)
          }
          onToggleTasks={(storyOptionId, isTasksExpanded) => {
            if (effectiveSearchQuery === '') {
              setExpandedTasksOptionId(isTasksExpanded ? null : storyOptionId);
              return;
            }
            setManualSearchExpansion((current) => ({
              query: effectiveSearchQuery,
              overrides: {
                ...(current.query === effectiveSearchQuery
                  ? current.overrides
                  : {}),
                [storyOptionId]: !isTasksExpanded,
              },
            }));
          }}
          onToggleTaskCreate={(storyOptionId) =>
            setTaskCreateDialogId(
              taskCreateDialogId === storyOptionId ? null : storyOptionId,
            )
          }
          onToggleOverflowMenu={(storyOptionId, isOpen) =>
            setOverflowMenuOpenId(isOpen ? null : storyOptionId)
          }
          onOpenColorPicker={(storyOptionId) => {
            setOverflowMenuOpenId(null);
            setColorPickerOptionId(storyOptionId);
          }}
          onOpenRename={(storyOptionId) => {
            setOverflowMenuOpenId(null);
            setRenameOptionId(storyOptionId);
          }}
          onOpenDescriptionEdit={(storyOptionId) => {
            setOverflowMenuOpenId(null);
            setDescriptionEditOptionId(storyOptionId);
          }}
          onOpenDeleteConfirm={(storyOptionId) => {
            setOverflowMenuOpenId(null);
            setDeleteConfirmOptionId(storyOptionId);
          }}
        />
      )}
      <div className="console-add-story-section">
        <button
          type="button"
          className="console-op-button"
          disabled={storyWriteInFlight}
          onClick={() => setStoryCreateDialogOpen(!storyCreateDialogOpen)}
        >
          Add story
        </button>
      </div>
      {taskCreateEntry !== null && (
        <ConsoleStoryTaskCreateModalDialog
          storyName={taskCreateEntry.storyName}
          onSubmit={(storyName, title) => onCreateIssue(storyName, title)}
          onClose={() => setTaskCreateDialogId(null)}
          onEdit={
            onStoryTaskCreateEdit !== undefined
              ? (storyName, title) => {
                  setTaskCreateDialogId(null);
                  onStoryTaskCreateEdit(storyName, title);
                }
              : undefined
          }
        />
      )}
      {storyCreateDialogOpen && (
        <ConsoleStoryCreateModalDialog
          onSubmit={(storyName, color) => onAddStory(storyName, color)}
          onClose={() => setStoryCreateDialogOpen(false)}
        />
      )}
      {colorPickerEntry !== null && (
        <ConsoleStoryColorSelectModalDialog
          storyName={colorPickerEntry.storyName}
          storyOptionId={colorPickerEntry.storyOptionId}
          onSelectColor={(storyOptionId, color) => {
            setColorPickerOptionId(null);
            onSelectColor(storyOptionId, color);
          }}
          onClose={() => setColorPickerOptionId(null)}
          disabled={colorChangeInFlight === colorPickerEntry.storyOptionId}
        />
      )}
      {deleteEntry !== null && (
        <ConsoleStoryDeleteModalDialog
          storyName={deleteEntry.storyName}
          isDeleting={activeDeleteState.isDeleting}
          deleteError={activeDeleteState.error}
          onConfirm={() => void handleDeleteConfirm(deleteEntry.storyOptionId)}
          onCancel={() => {
            setDeleteConfirmOptionId(null);
            setDeleteStates({});
          }}
        />
      )}
      {renameEntry !== null && (
        <ConsoleStoryRenameModalDialog
          currentName={renameEntry.storyName}
          onSubmit={(newName) =>
            onRenameStory(renameEntry.storyOptionId, newName)
          }
          onClose={() => setRenameOptionId(null)}
        />
      )}
      {descriptionEntry !== null && (
        <ConsoleStoryDescriptionModalDialog
          currentDescription={descriptionEntry.description ?? ''}
          onSubmit={(newDescription) =>
            onUpdateDescription(descriptionEntry.storyOptionId, newDescription)
          }
          onClose={() => setDescriptionEditOptionId(null)}
        />
      )}
    </div>
  );
};
