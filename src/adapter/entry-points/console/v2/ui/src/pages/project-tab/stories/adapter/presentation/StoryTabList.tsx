import { type FormEvent, useRef, useState } from 'react';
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
type ChangeType =
  | { field: 'status'; status: string }
  | { field: 'storyOptionId'; storyOptionId: string | null }
  | { field: 'agent'; agent: string | null }
  | { field: 'nextActionDate'; nextActionDate: Date | null }
  | { field: 'nextActionHour'; nextActionHour: number | null }
  | { field: 'dependedIssueUrls'; dependedIssueUrls: string[] };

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
  agents: { agentOptionId: string; name: string; color: string }[];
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
    agents.length === 0
      ? item.agent === null
        ? []
        : [{ agentOptionId: item.agent, name: item.agent, color: '' }]
      : agents;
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
    item.agent !== null &&
    availableAgents.some((agent) => agent.agentOptionId === item.agent)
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
        {availableAgents.map((agent) => (
          <option key={agent.agentOptionId} value={agent.agentOptionId}>
            {agent.name}
          </option>
        ))}
      </select>
    </div>
  );
};

const StoryRowOverflowMenu = ({
  onOpenDialog,
}: {
  onOpenDialog: (kind: 'color' | 'rename' | 'description' | 'delete') => void;
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const choose = (kind: 'color' | 'rename' | 'description' | 'delete') => {
    setIsOpen(false);
    onOpenDialog(kind);
  };
  return (
    <div className="console-story-overflow-container">
      <button
        type="button"
        className="console-story-overflow-btn"
        aria-label="More options"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
      >
        ⋯
      </button>
      {isOpen && (
        <div role="menu" className="console-story-overflow-menu">
          <button
            type="button"
            role="menuitem"
            className="console-story-overflow-option"
            onClick={() => choose('color')}
          >
            Change color
          </button>
          <button
            type="button"
            role="menuitem"
            className="console-story-overflow-option"
            onClick={() => choose('rename')}
          >
            Rename
          </button>
          <button
            type="button"
            role="menuitem"
            className="console-story-overflow-option"
            onClick={() => choose('description')}
          >
            Edit description
          </button>
          <button
            type="button"
            role="menuitem"
            className="console-story-overflow-option console-story-overflow-option--danger"
            onClick={() => choose('delete')}
          >
            Delete story
          </button>
        </div>
      )}
    </div>
  );
};

export const StoryTabRowView = ({
  row,
  isExpanded,
  projectNameWithOwner,
  onToggle,
  shownRowFields = [...STORY_TAB_ROW_FIELDS],
  statusOptionNames = [],
  agentOptions = [],
  agentNames = [],
  storyOptions = [],
  now = new Date(),
  onTaskChange,
  onOpenItem,
  onOpenDialog,
  onStoryReorder,
}: {
  row: StoryTabRow;
  isExpanded: boolean;
  projectNameWithOwner?: string;
  onToggle: () => void;
  shownRowFields?: StoryTabRowField[];
  statusOptionNames?: string[];
  agentOptions?: { agentOptionId: string; name: string; color: string }[];
  agentNames?: string[];
  storyOptions?: { storyOptionId: string; name: string }[];
  now?: Date;
  onTaskChange?: (id: string, change: ChangeType) => void;
  onOpenItem?: (id: string) => void;
  revision?: number;
  onOpenDialog?: (dialog: StoryDialog) => void;
  onStoryReorder?: (
    storyOptionId: string,
    direction: 'up' | 'down',
    targetStoryOptionId: string | null,
  ) => Promise<void>;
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
      {projectNameWithOwner !== undefined && projectNameWithOwner !== '' && (
        <button
          type="button"
          onClick={() => onOpenDialog?.({ kind: 'task', row })}
        >
          + Add task
        </button>
      )}
      <button
        type="button"
        aria-label="Move up"
        onClick={() => void onStoryReorder?.(row.storyOptionId, 'up', null)}
      >
        Move up
      </button>
      <button
        type="button"
        aria-label="Move down"
        onClick={() => void onStoryReorder?.(row.storyOptionId, 'down', null)}
      >
        Move down
      </button>
      <StoryRowOverflowMenu
        onOpenDialog={(kind) => onOpenDialog?.({ kind, row })}
      />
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
              agents={
                agentOptions.length > 0
                  ? agentOptions
                  : agentNames.map((name) => ({
                      agentOptionId: name,
                      name,
                      color: '',
                    }))
              }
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
  projectNameWithOwner?: string;
  filter?: StoryTabFilter;
  shownRowFields?: StoryTabRowField[];
  statusOptionNames?: string[];
  agentOptions?: { agentOptionId: string; name: string; color: string }[];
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
  onStoryAdd?: (storyName: string, color: string) => Promise<void>;
  onStoryRename?: (storyOptionId: string, newName: string) => Promise<void>;
  onStoryColor?: (storyOptionId: string, newColor: string) => Promise<void>;
  onStoryDescription?: (
    storyOptionId: string,
    description: string,
  ) => Promise<void>;
  onStoryReorder?: (
    storyOptionId: string,
    direction: 'up' | 'down',
    targetStoryOptionId: string | null,
  ) => Promise<void>;
  onStoryDelete?: (storyOptionId: string) => Promise<void>;
  onStorySortByColor?: () => Promise<void>;
  onCreateIssue?: (
    storyName: string,
    title: string,
    body: string,
    agentOptionId: string | null,
    referenceUrl: string | null,
  ) => Promise<void>;
  error?: string;
};
type StoryDialog =
  | { kind: 'add' }
  | {
      kind: 'rename' | 'color' | 'description' | 'delete' | 'task';
      row: StoryTabRow;
    };
const toggleField = (fields: StoryTabRowField[], field: StoryTabRowField) =>
  fields.includes(field)
    ? fields.filter((value) => value !== field)
    : [...fields, field];

const StoryOperationDialog = ({
  dialog,
  agentOptions,
  onClose,
  onSubmit,
  onStoryAdd,
  onStoryRename,
  onStoryColor,
  onStoryDescription,
  onStoryDelete,
  onCreateIssue,
}: {
  dialog: StoryDialog;
  agentOptions: { agentOptionId: string; name: string; color: string }[];
  onClose: () => void;
  onSubmit: (action: () => Promise<void>) => Promise<void>;
  onStoryAdd?: StoryTabListProps['onStoryAdd'];
  onStoryRename?: StoryTabListProps['onStoryRename'];
  onStoryColor?: StoryTabListProps['onStoryColor'];
  onStoryDescription?: StoryTabListProps['onStoryDescription'];
  onStoryDelete?: StoryTabListProps['onStoryDelete'];
  onCreateIssue?: StoryTabListProps['onCreateIssue'];
}) => {
  const [name, setName] = useState(
    dialog.kind === 'add' ? '' : 'row' in dialog ? dialog.row.name : '',
  );
  const [color, setColor] = useState(
    dialog.kind === 'color' && 'row' in dialog ? dialog.row.color : 'RED',
  );
  const [description, setDescription] = useState(
    dialog.kind === 'description' && 'row' in dialog
      ? dialog.row.description
      : '',
  );
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [agentOptionId, setAgentOptionId] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (dialog.kind === 'add' && onStoryAdd !== undefined)
      void onSubmit(() => onStoryAdd(name.trim(), color));
    if (dialog.kind === 'rename' && onStoryRename !== undefined)
      void onSubmit(() => onStoryRename(dialog.row.storyOptionId, name.trim()));
    if (dialog.kind === 'color' && onStoryColor !== undefined)
      void onSubmit(() => onStoryColor(dialog.row.storyOptionId, color));
    if (dialog.kind === 'description' && onStoryDescription !== undefined)
      void onSubmit(() =>
        onStoryDescription(dialog.row.storyOptionId, description),
      );
    if (dialog.kind === 'delete' && onStoryDelete !== undefined)
      void onSubmit(() => onStoryDelete(dialog.row.storyOptionId));
    if (dialog.kind === 'task' && onCreateIssue !== undefined)
      void onSubmit(() =>
        onCreateIssue(
          dialog.row.name,
          title.trim(),
          body,
          agentOptionId || null,
          null,
        ),
      );
  };
  const heading =
    dialog.kind === 'add'
      ? 'Add story'
      : dialog.kind === 'task'
        ? `Add task to ${dialog.row.name}`
        : dialog.kind === 'delete'
          ? 'Delete story'
          : dialog.kind === 'rename'
            ? 'Rename story'
            : dialog.kind === 'color'
              ? `Change color for ${dialog.row.name}`
              : 'Edit description';
  return (
    <div role="dialog" aria-label={heading}>
      <h2>{heading}</h2>
      <form onSubmit={submit}>
        {(dialog.kind === 'add' || dialog.kind === 'rename') && (
          <input
            aria-label="Story name"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        )}
        {(dialog.kind === 'add' || dialog.kind === 'color') && (
          <select
            aria-label="Story color"
            value={color}
            onChange={(event) => setColor(event.target.value)}
          >
            {Object.keys(colors).map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        )}
        {dialog.kind === 'description' && (
          <textarea
            aria-label="Story description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        )}
        {dialog.kind === 'task' && (
          <>
            <input
              aria-label="Task title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
            <textarea
              aria-label="Task body"
              value={body}
              onChange={(event) => setBody(event.target.value)}
            />
            <select
              aria-label="Set agent"
              value={agentOptionId}
              onChange={(event) => setAgentOptionId(event.target.value)}
            >
              <option value="">— agent —</option>
              {agentOptions.map((agent) => (
                <option key={agent.agentOptionId} value={agent.agentOptionId}>
                  {agent.name}
                </option>
              ))}
            </select>
          </>
        )}
        {dialog.kind === 'delete' ? (
          <button type="submit">Keep child tasks</button>
        ) : (
          <button type="submit">
            {dialog.kind === 'task' ? 'Create task' : 'Save story'}
          </button>
        )}
        <button type="button" onClick={onClose}>
          Cancel
        </button>
      </form>
    </div>
  );
};

export const StoryTabList = ({
  rows,
  summary,
  projectNameWithOwner,
  filter,
  shownRowFields = [...STORY_TAB_ROW_FIELDS],
  statusOptionNames = [],
  agentOptions = [],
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
  onStoryAdd,
  onStoryRename,
  onStoryColor,
  onStoryDescription,
  onStoryReorder,
  onStoryDelete,
  onStorySortByColor,
  onCreateIssue,
  error,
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
  const [dialog, setDialog] = useState<StoryDialog | null>(null);
  const [sortPending, setSortPending] = useState(false);
  const run = async (action: () => Promise<void>) => {
    await action();
    setDialog(null);
  };
  return (
    <section
      className="console-story-list-container"
      data-story-tab-revision={revision}
    >
      {error !== undefined && <p role="alert">{error}</p>}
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
            projectNameWithOwner={projectNameWithOwner}
            isExpanded={
              expanded(row.storyOptionId) || (row.isSearchExpanded ?? false)
            }
            onToggle={() => onToggleStory(row.storyOptionId)}
            shownRowFields={shownRowFields}
            statusOptionNames={statusOptionNames}
            agentOptions={agentOptions}
            agentNames={agentNames}
            storyOptions={storyOptions}
            now={now}
            onTaskChange={onTaskChange}
            onOpenItem={onOpenItem}
            onOpenDialog={setDialog}
            onStoryReorder={onStoryReorder}
          />
        ))}
      </ul>
      {rows.length === 0 && <p>No active stories</p>}
      <button type="button" onClick={() => setDialog({ kind: 'add' })}>
        Add story
      </button>
      <button
        type="button"
        disabled={sortPending}
        onClick={() => {
          if (onStorySortByColor === undefined) return;
          setSortPending(true);
          void onStorySortByColor().finally(() => setSortPending(false));
        }}
      >
        Sort by color
      </button>
      {dialog !== null && (
        <StoryOperationDialog
          dialog={dialog}
          agentOptions={agentOptions}
          onClose={() => setDialog(null)}
          onSubmit={run}
          onStoryAdd={onStoryAdd}
          onStoryRename={onStoryRename}
          onStoryColor={onStoryColor}
          onStoryDescription={onStoryDescription}
          onStoryDelete={onStoryDelete}
          onCreateIssue={onCreateIssue}
        />
      )}
    </section>
  );
};
