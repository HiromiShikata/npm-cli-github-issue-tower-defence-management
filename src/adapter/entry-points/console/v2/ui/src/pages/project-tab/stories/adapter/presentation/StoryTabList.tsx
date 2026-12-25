import { useRef, useState } from 'react';
import type { ProjectItemFieldChange } from '../../../../../domain/PendingOperation';
import type { ProjectItem } from '../../../../../domain/ProjectItem';
import { Badge } from '../../../../../shared/ui/Badge';
import {
  isStoryTabTaskReactivationPending,
  type StoryTabFilter,
  type StoryTabRow,
  type StoryTabSummary as StoryTabSummaryValue,
} from '../../domain/storyTabRows';
import {
  STORY_TAB_ROW_FIELDS,
  type StoryTabRowField,
} from '../../domain/storyTabViewState';

const colors: Record<string, string> = {
  RED: '#f85149',
  YELLOW: '#d29922',
  BLUE: '#4493f8',
  GREEN: '#3fb950',
  ORANGE: '#db6d28',
  PINK: '#db61a2',
  PURPLE: '#a371f7',
  GRAY: '#848d97',
};
const tone = (color: string) => colors[color] ?? colors.GRAY;
const hours = Array.from({ length: 24 }, (_, hour) => hour);
const rowLabels: Record<StoryTabRowField, string> = {
  story: 'Story',
  status: 'Status',
  dependedIssueUrl: 'Depended Issue URL',
  nextActionDate: 'Next Action Date',
  nextActionHour: 'Next Action Hour',
  agent: 'Agent',
};
type ChangeType = Exclude<
  ProjectItemFieldChange,
  { field: 'isClosed' } | { field: 'none' }
>;

export const StoryTabSummary = ({
  summary,
}: {
  summary: StoryTabSummaryValue;
}) => (
  <div className="console-story-count-summary">
    <div
      data-count={`Tasks ${summary.visibleTaskCount} / ${summary.totalTaskCount}`}
    >
      Tasks{' '}
      <strong>{`${summary.visibleTaskCount} / ${summary.totalTaskCount}`}</strong>
    </div>
    <div
      data-count={`Stories ${summary.visibleStoryCount} / ${summary.totalStoryCount}`}
    >
      Stories{' '}
      <strong>
        {`${summary.visibleStoryCount} / ${summary.totalStoryCount}`}
      </strong>
    </div>
  </div>
);

const TaskControls = ({
  item,
  statuses,
  agents,
  stories,
  shownRowFields,
  onChange,
}: {
  item: ProjectItem;
  statuses: string[];
  agents: string[];
  stories: { storyOptionId: string; name: string }[];
  shownRowFields: StoryTabRowField[];
  onChange?: (id: string, change: ChangeType) => void;
}) => {
  const availableStoryOptionIds = new Set(
    stories.map((story) => story.storyOptionId),
  );
  const [selectedStoryOptionId, setSelectedStoryOptionId] = useState(() =>
    item.storyOptionId !== null &&
    availableStoryOptionIds.has(item.storyOptionId)
      ? item.storyOptionId
      : '',
  );
  const availableAgents =
    agents.length === 0 ? (item.agent === null ? [] : [item.agent]) : agents;
  const dependedIssueUrlsText = item.dependedIssueUrls.join(', ');
  const committedDependedIssueUrlsText = useRef(dependedIssueUrlsText);
  const storedDateValue = item.nextActionDate?.toISOString().slice(0, 10) ?? '';
  const committedDateValue = useRef(storedDateValue);
  const selectedStatus =
    item.status !== null && statuses.includes(item.status) ? item.status : '';
  const selectedHour =
    item.nextActionHour !== null && hours.includes(item.nextActionHour)
      ? String(item.nextActionHour)
      : '';
  const selectedAgent =
    item.agent !== null && availableAgents.includes(item.agent)
      ? item.agent
      : '';
  const emit = (change: ChangeType) => onChange?.(item.projectItemId, change);
  const commitDependedIssueUrls = (value: string) => {
    const dependedIssueUrls = value
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    const normalizedValue = dependedIssueUrls.join(', ');
    if (normalizedValue === committedDependedIssueUrlsText.current) return;
    committedDependedIssueUrlsText.current = normalizedValue;
    emit({ field: 'dependedIssueUrls', dependedIssueUrls });
  };
  const commitNextActionDate = (input: HTMLInputElement) => {
    if (input.value === committedDateValue.current) return;
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(input.value) ||
      Number.isNaN(Date.parse(input.value))
    ) {
      input.value = committedDateValue.current;
      return;
    }
    committedDateValue.current = input.value;
    emit({
      field: 'nextActionDate',
      nextActionDate: new Date(`${input.value}T00:00:00Z`),
    });
  };
  return (
    <div className="console-story-task-ops">
      <select
        hidden={!shownRowFields.includes('story')}
        aria-label="Set story"
        value={selectedStoryOptionId}
        onChange={(event) => {
          setSelectedStoryOptionId(event.target.value);
          emit({
            field: 'storyOptionId',
            storyOptionId: event.target.value || null,
          });
        }}
      >
        <option value="" disabled={item.storyOptionId !== null}>
          — story —
        </option>
        {stories.map((story) => (
          <option key={story.storyOptionId} value={story.storyOptionId}>
            {story.name}
          </option>
        ))}
      </select>
      <select
        hidden={!shownRowFields.includes('status')}
        aria-label="Set status"
        value={selectedStatus}
        onChange={(event) =>
          emit({ field: 'status', status: event.target.value })
        }
      >
        <option value="" disabled={item.status !== null}>
          — status —
        </option>
        {statuses.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      <input
        hidden={!shownRowFields.includes('dependedIssueUrl')}
        aria-label="Set depended issue URL"
        defaultValue={dependedIssueUrlsText}
        onBlur={(event) => commitDependedIssueUrls(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
      <div hidden={!shownRowFields.includes('nextActionDate')}>
        <input
          type="date"
          aria-label="Set next action date"
          defaultValue={storedDateValue}
          onBlur={(event) => {
            event.currentTarget.dispatchEvent(
              new Event('change', { bubbles: true }),
            );
            commitNextActionDate(event.currentTarget);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Tab') {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
        {
          <button
            type="button"
            aria-label="Clear next action date"
            onClick={() =>
              emit({ field: 'nextActionDate', nextActionDate: null })
            }
          >
            Clear
          </button>
        }
      </div>
      <select
        hidden={!shownRowFields.includes('nextActionHour')}
        aria-label="Set next action hour"
        value={selectedHour}
        onChange={(event) =>
          emit({
            field: 'nextActionHour',
            nextActionHour:
              event.target.value === '' ? null : Number(event.target.value),
          })
        }
      >
        <option value="" disabled={item.nextActionHour !== null}>
          — hour —
        </option>
        {hours.map((hour) => (
          <option key={hour} value={hour}>
            {hour}
          </option>
        ))}
      </select>
      <select
        hidden={!shownRowFields.includes('agent')}
        aria-label="Set agent"
        value={selectedAgent}
        onChange={(event) =>
          emit({ field: 'agent', agent: event.target.value || null })
        }
      >
        <option value="" disabled={item.agent !== null}>
          — agent —
        </option>
        {[...new Set(availableAgents)].map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
    </div>
  );
};

export const StoryTabRowView = ({
  row,
  isExpanded,
  onToggle,
  shownRowFields = [...STORY_TAB_ROW_FIELDS],
  statusOptionNames = [],
  agentNames = [],
  storyOptions = [],
  now = new Date(),
  onTaskChange,
  onOpenItem,
}: {
  row: StoryTabRow;
  isExpanded: boolean;
  onToggle: () => void;
  shownRowFields?: StoryTabRowField[];
  statusOptionNames?: string[];
  agentNames?: string[];
  storyOptions?: { storyOptionId: string; name: string }[];
  now?: Date;
  onTaskChange?: (id: string, change: ChangeType) => void;
  onOpenItem?: (id: string) => void;
  revision?: number;
}) => (
  <li className="console-story-list-row">
    <div className="console-story-list-row-main">
      <span
        className="console-storytag"
        style={{ color: tone(row.color), borderColor: tone(row.color) }}
      >
        <span
          className="console-story-dot"
          style={{ backgroundColor: tone(row.color) }}
        />
        {row.name}
      </span>
      <Badge>{String(row.badgeCount)}</Badge>
      <button
        type="button"
        className="console-story-chevron"
        aria-label={isExpanded ? 'Hide tasks' : 'Show tasks'}
        onClick={onToggle}
      >
        {isExpanded ? '▾' : '▸'}
      </button>
    </div>
    {row.description !== '' && (
      <p className="console-story-description">{row.description}</p>
    )}
    {isExpanded && (
      <ul className="console-story-task-list">
        {row.items.map((item) => (
          <li
            key={item.projectItemId}
            className={`console-story-task-row${isStoryTabTaskReactivationPending(item, now) ? ' console-story-task-row--reactivation-pending' : ''}`}
          >
            <button
              type="button"
              className="console-story-task-title"
              onClick={() => onOpenItem?.(item.projectItemId)}
            >
              {item.title}
            </button>
            <TaskControls
              item={item}
              statuses={statusOptionNames}
              agents={agentNames}
              stories={storyOptions}
              shownRowFields={shownRowFields}
              onChange={onTaskChange}
            />
          </li>
        ))}
      </ul>
    )}
  </li>
);

export type StoryTabListProps = {
  rows: StoryTabRow[];
  summary: StoryTabSummaryValue;
  filter?: StoryTabFilter;
  shownRowFields?: StoryTabRowField[];
  statusOptionNames?: string[];
  agentNames?: string[];
  expandedStoryIds: ReadonlySet<string> | string[];
  storyOptions?: { storyOptionId: string; name: string }[];
  now?: Date;
  onToggleStory: (id: string) => void;
  onFilterChange?: (filter: StoryTabFilter) => void;
  onShownRowFieldsChange?: (fields: StoryTabRowField[]) => void;
  onTaskChange?: (id: string, change: ChangeType) => void;
  onOpenItem?: (id: string) => void;
  revision?: number;
};
const toggleField = (fields: StoryTabRowField[], field: StoryTabRowField) =>
  fields.includes(field)
    ? fields.filter((value) => value !== field)
    : [...fields, field];

export const StoryTabList = ({
  rows,
  summary,
  filter,
  shownRowFields = [...STORY_TAB_ROW_FIELDS],
  statusOptionNames = [],
  agentNames = [],
  storyOptions = [],
  expandedStoryIds,
  now = new Date(),
  onToggleStory,
  onFilterChange,
  onShownRowFieldsChange,
  onTaskChange,
  onOpenItem,
  revision = 0,
}: StoryTabListProps) => {
  const current = filter ?? {
    searchQuery: '',
    selectedStatuses: null,
    hideArchived: true,
    hideTriggered: false,
    hideEmpty: false,
  };
  const statuses =
    current.selectedStatuses ??
    statusOptionNames.filter((name) => name !== 'Done');
  const expanded = (id: string) =>
    expandedStoryIds instanceof Set
      ? expandedStoryIds.has(id)
      : Array.isArray(expandedStoryIds) && expandedStoryIds.includes(id);
  const update = (next: StoryTabFilter) => onFilterChange?.(next);
  return (
    <section
      className="console-story-list-container"
      data-story-tab-revision={revision}
    >
      <div className="console-story-filter-bar">
        <fieldset className="console-story-status-filter">
          <legend>Status</legend>
          {statusOptionNames.map((name) => (
            <label key={name}>
              <input
                type="checkbox"
                aria-label={name}
                checked={statuses.includes(name)}
                onChange={() =>
                  update({
                    ...current,
                    selectedStatuses: statuses.includes(name)
                      ? statuses.filter((value) => value !== name)
                      : [...statuses, name],
                  })
                }
              />
              {name}
            </label>
          ))}
          <button
            type="button"
            disabled={statuses.length === 0}
            onClick={() => update({ ...current, selectedStatuses: [] })}
          >
            Clear
          </button>
        </fieldset>
        <fieldset className="console-story-row-field-toggles">
          <legend>Display items</legend>
          {STORY_TAB_ROW_FIELDS.map((field) => (
            <label key={field}>
              <input
                type="checkbox"
                checked={shownRowFields.includes(field)}
                onChange={() =>
                  onShownRowFieldsChange?.(toggleField(shownRowFields, field))
                }
              />
              {rowLabels[field]}
            </label>
          ))}
        </fieldset>
        <div className="console-story-search-input">
          <input
            type="search"
            aria-label="ストーリーとタスクを検索"
            value={current.searchQuery}
            onChange={(event) =>
              update({ ...current, searchQuery: event.target.value })
            }
          />
          <button
            type="button"
            aria-label="検索をクリア"
            hidden={current.searchQuery === ''}
            onClick={() => update({ ...current, searchQuery: '' })}
          >
            ×
          </button>
        </div>
      </div>
      <div className="console-story-counts-and-toggles">
        <StoryTabSummary summary={summary} />
        <div className="console-story-visibility-toggles">
          {(['hideArchived', 'hideTriggered', 'hideEmpty'] as const).map(
            (field) => (
              <label key={field} className="console-story-visibility-toggle">
                <span>
                  {field === 'hideArchived'
                    ? 'Hide archived'
                    : field === 'hideTriggered'
                      ? 'Hide triggered'
                      : 'Hide empty'}
                </span>
                <span className="console-toggle-switch">
                  <input
                    type="checkbox"
                    aria-label={
                      field === 'hideArchived'
                        ? 'Hide archived'
                        : field === 'hideTriggered'
                          ? 'Hide triggered'
                          : 'Hide empty'
                    }
                    checked={current[field]}
                    onChange={() =>
                      update({ ...current, [field]: !current[field] })
                    }
                  />
                  <span className="console-toggle-switch-thumb" />
                </span>
              </label>
            ),
          )}
        </div>
      </div>
      <ul className="console-story-list">
        {rows.map((row) => (
          <StoryTabRowView
            key={row.storyOptionId}
            row={row}
            isExpanded={
              expanded(row.storyOptionId) || (row.isSearchExpanded ?? false)
            }
            onToggle={() => onToggleStory(row.storyOptionId)}
            shownRowFields={shownRowFields}
            statusOptionNames={statusOptionNames}
            agentNames={agentNames}
            storyOptions={storyOptions}
            now={now}
            onTaskChange={onTaskChange}
            onOpenItem={onOpenItem}
          />
        ))}
      </ul>
      {rows.length === 0 && <p>No active stories</p>}
    </section>
  );
};
