import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import type { ConsoleVersion } from '../../../../domain/ConsoleVersion';
import {
  PROJECT_TAB_NAMES,
  type ProjectTabName,
} from '../../../../domain/ProjectTab';
import { PROJECT_TAB_URL_SEGMENTS } from '../../../../domain/ProjectTabUrlSegment';
import type { Story } from '../../../../domain/Story';
import type { TimerSettings } from '../../../../domain/TimerSettings';
import { Badge } from '../../../../shared/ui/Badge';
import type { RejectedOperationCountState } from '../../../../usecase/rejectedOperationCountState';
import { ConsoleVersionSelector } from './ConsoleVersionSelector';
import { CreateTaskDialog } from './CreateTaskDialog';
import { isCreateTaskButtonEnabled } from './consoleHeaderControls';
import { PreparingLimitDialog } from './PreparingLimitDialog';

const TAB_LABELS: Record<ProjectTabName, string> = {
  TodoByHuman: 'Todo by human',
  AwaitingOwner: 'Awaiting Owner',
  FailedPreparation: 'Failed Preparation',
  WorkflowBlocker: 'Workflow Blocker',
  Queued: 'Queued',
  Stories: 'Stories',
};
export type ConsoleHeaderProps = {
  pjcode: string;
  tabName: ProjectTabName;
  selectedVersion: ConsoleVersion;
  rejectedOperationCount: RejectedOperationCountState;
  onSelectVersion: (version: ConsoleVersion) => void;
  timerSettings?: TimerSettings;
  timerStart?: number | null;
  timerNow?: number;
  timerProjectMinutes?: number;
  onSaveTimerSettings?: (settings: TimerSettings) => Promise<void>;
  onClearTimerStart?: () => void;
  projectList?: string[];
  githubProjectUrl?: string;
  generatedAt?: string | null;
  tabCounts?: Partial<Record<ProjectTabName, number>>;
  isLoading?: boolean;
  preparingLimit?: number | null;
  createTaskNameWithOwner?: string | null;
  stories?: Story[];
  onSavePreparingLimit?: (
    raw: string,
  ) => Promise<{ ok: true } | { ok: false; reason: string }>;
  onCreateTask?: (input: {
    title: string;
    body: string;
    storyName: string;
  }) => Promise<{ ok: true } | { ok: false; reason: string }>;
};

const TimerSettingsDialog = ({
  settings,
  projectList,
  onSave,
  onClose,
}: {
  settings: TimerSettings;
  projectList: string[];
  onSave: (settings: TimerSettings) => Promise<void>;
  onClose: () => void;
}) => {
  const [draft, setDraft] = useState(settings);
  return (
    <div
      role="dialog"
      aria-label="Timer"
      className="fixed right-2 top-14 z-10 rounded border border-[#30363d] bg-[#161b22] p-4 shadow-lg"
    >
      <h2 className="mb-3 text-base">Timer</h2>
      <label className="mb-3 flex items-center gap-2">
        <input
          type="checkbox"
          aria-label="Timer Mode"
          checked={draft.timerMode}
          onChange={(event) =>
            setDraft({ ...draft, timerMode: event.target.checked })
          }
        />
        Timer Mode
      </label>
      {projectList.map((projectCode) => (
        <label
          key={projectCode}
          className="mb-2 flex items-center justify-between gap-4"
        >
          {projectCode}
          <input
            type="number"
            aria-label={`Minutes for ${projectCode}`}
            min={0}
            value={draft.projectMinutes[projectCode] ?? 30}
            onChange={(event) =>
              setDraft({
                ...draft,
                projectMinutes: {
                  ...draft.projectMinutes,
                  [projectCode]: Math.max(0, Number(event.target.value) || 0),
                },
              })
            }
          />
        </label>
      ))}
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" onClick={() => void onSave(draft).then(onClose)}>
          Save and Close
        </button>
      </div>
    </div>
  );
};

export const ConsoleHeader = ({
  pjcode,
  tabName,
  selectedVersion,
  rejectedOperationCount,
  onSelectVersion,
  timerSettings = { timerMode: false, projectMinutes: {} },
  timerStart = null,
  timerNow = Date.now(),
  timerProjectMinutes = 30,
  onSaveTimerSettings = async () => undefined,
  onClearTimerStart = () => undefined,
  projectList = [pjcode],
  githubProjectUrl,
  generatedAt = null,
  tabCounts = {},
  isLoading = false,
  preparingLimit = null,
  createTaskNameWithOwner = null,
  stories = [],
  onSavePreparingLimit = async () => ({ ok: true as const }),
  onCreateTask = async () => ({ ok: true as const }),
}: ConsoleHeaderProps) => {
  return (
    <ConsoleHeaderContent
      pjcode={pjcode}
      tabName={tabName}
      selectedVersion={selectedVersion}
      rejectedOperationCount={rejectedOperationCount}
      onSelectVersion={onSelectVersion}
      timerSettings={timerSettings}
      timerStart={timerStart}
      timerNow={timerNow}
      timerProjectMinutes={timerProjectMinutes}
      onSaveTimerSettings={onSaveTimerSettings}
      onClearTimerStart={onClearTimerStart}
      projectList={projectList}
      githubProjectUrl={githubProjectUrl}
      generatedAt={generatedAt}
      tabCounts={tabCounts}
      isLoading={isLoading}
      preparingLimit={preparingLimit}
      createTaskNameWithOwner={createTaskNameWithOwner}
      stories={stories}
      onSavePreparingLimit={onSavePreparingLimit}
      onCreateTask={onCreateTask}
    />
  );
};

type ConsoleHeaderContentProps = Omit<
  ConsoleHeaderProps,
  | 'timerSettings'
  | 'timerStart'
  | 'timerNow'
  | 'timerProjectMinutes'
  | 'onSaveTimerSettings'
  | 'onClearTimerStart'
  | 'projectList'
  | 'githubProjectUrl'
  | 'generatedAt'
  | 'tabCounts'
  | 'isLoading'
> & {
  timerSettings: TimerSettings;
  timerStart: number | null;
  timerNow: number;
  timerProjectMinutes: number;
  onSaveTimerSettings: (settings: TimerSettings) => Promise<void>;
  onClearTimerStart: () => void;
  projectList: string[];
  githubProjectUrl?: string;
  generatedAt: string | null;
  tabCounts: Partial<Record<ProjectTabName, number>>;
  isLoading: boolean;
  preparingLimit: number | null;
  createTaskNameWithOwner: string | null;
  stories: Story[];
  onSavePreparingLimit: NonNullable<ConsoleHeaderProps['onSavePreparingLimit']>;
  onCreateTask: NonNullable<ConsoleHeaderProps['onCreateTask']>;
};

const ConsoleHeaderContent = ({
  pjcode,
  tabName,
  selectedVersion,
  rejectedOperationCount,
  onSelectVersion,
  timerSettings,
  timerStart,
  timerNow,
  timerProjectMinutes,
  onSaveTimerSettings,
  onClearTimerStart,
  projectList,
  githubProjectUrl,
  generatedAt,
  tabCounts,
  isLoading,
  preparingLimit,
  createTaskNameWithOwner,
  stories,
  onSavePreparingLimit,
  onCreateTask,
}: ConsoleHeaderContentProps) => {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [preparingLimitDialogOpen, setPreparingLimitDialogOpen] =
    useState(false);
  const [createTaskDialogOpen, setCreateTaskDialogOpen] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const timerRemaining =
    timerStart === null
      ? null
      : Math.max(0, timerProjectMinutes * 60000 - (timerNow - timerStart));
  const timerExpired = timerRemaining === 0 && timerStart !== null;
  const snapshotAge =
    generatedAt === null ? null : formatSnapshotAge(generatedAt, timerNow);
  useEffect(() => {
    if (timerStart !== null && !timerSettings.timerMode) onClearTimerStart();
  }, [timerSettings.timerMode, timerStart, onClearTimerStart]);
  return (
    <header className="bg-[#161b22] text-[#e6edf3]">
      <div className="flex min-h-[36px] items-center gap-[12px] overflow-visible px-[8px] py-[4px]">
        <button
          type="button"
          aria-label="Select project"
          aria-haspopup="menu"
          onClick={() => setProjectMenuOpen(!projectMenuOpen)}
          className="rounded px-[4px] py-[2px] text-[0.8125rem] font-semibold"
        >
          {pjcode} ▾
        </button>
        {projectMenuOpen && (
          <div
            role="menu"
            className="absolute z-20 mt-24 rounded border border-[#30363d] bg-[#161b22] p-2"
          >
            {projectList.map((projectCode) => (
              <Link
                key={projectCode}
                to="/projects/$pjcode/$tabSegment"
                params={{
                  pjcode: projectCode,
                  tabSegment: PROJECT_TAB_URL_SEGMENTS[tabName],
                }}
                role="menuitem"
                className="block px-3 py-1"
                onClick={() => setProjectMenuOpen(false)}
              >
                {projectCode}
              </Link>
            ))}
          </div>
        )}
        {githubProjectUrl && (
          <a
            href={githubProjectUrl}
            target="_blank"
            rel="noreferrer"
            aria-label="Open GitHub project"
          >
            ↗
          </a>
        )}
        <button
          type="button"
          aria-label="Timer"
          aria-haspopup="dialog"
          onClick={() => setDialogOpen(true)}
        >
          ⏱
        </button>
        <button
          type="button"
          aria-label="Open max settings"
          aria-haspopup="dialog"
          className="console-tab-settings-button"
          onClick={() => setPreparingLimitDialogOpen(true)}
        >
          ⚙
        </button>
        {pjcode !== '' && (
          <button
            type="button"
            aria-label="Create new task"
            title="Create new task"
            className="console-task-create-button"
            disabled={
              !isCreateTaskButtonEnabled({
                nameWithOwner: createTaskNameWithOwner,
                storyCount: stories.length,
              })
            }
            onClick={() => setCreateTaskDialogOpen(true)}
          >
            +
          </button>
        )}
        {preparingLimitDialogOpen && (
          <PreparingLimitDialog
            pjcode={pjcode}
            initialValue={preparingLimit}
            onSave={onSavePreparingLimit}
            onClose={() => setPreparingLimitDialogOpen(false)}
          />
        )}
        {createTaskDialogOpen && (
          <CreateTaskDialog
            stories={stories}
            onSave={onCreateTask}
            onClose={() => setCreateTaskDialogOpen(false)}
          />
        )}
        {dialogOpen && (
          <TimerSettingsDialog
            settings={timerSettings}
            projectList={projectList}
            onSave={onSaveTimerSettings}
            onClose={() => setDialogOpen(false)}
          />
        )}
        {snapshotAge !== null && (
          <span
            data-testid="console-snapshot-age"
            title={generatedAt ?? undefined}
          >
            snapshot: {snapshotAge}
          </span>
        )}
        <div className="ml-auto flex items-center gap-3">
          <span
            data-testid="rejected-operation-count"
            aria-label={
              rejectedOperationCount.kind === 'unavailable'
                ? 'Rejected operations unavailable'
                : undefined
            }
            role="img"
            className="leading-none"
          >
            <Badge
              className={`h-[16.1875px] ${rejectedOperationCount.kind === 'counted' && rejectedOperationCount.count === 0 ? 'bg-[#30363d]' : ''}`}
            >
              {rejectedOperationCount.kind === 'counted'
                ? rejectedOperationCount.count
                : '?'}
            </Badge>
          </span>
          <ConsoleVersionSelector
            selectedVersion={selectedVersion}
            onSelectVersion={onSelectVersion}
          />
        </div>
      </div>
      {timerStart !== null && (
        <div
          data-testid="console-project-timer-band"
          className="flex min-h-7 items-center gap-2 bg-[#2d0000] px-3 text-sm"
        >
          <div className="h-1 flex-1 bg-[#5c1a1a]">
            <div
              className="h-full bg-[#f85149]"
              style={{
                width: `${timerExpired ? 100 : Math.max(0, Math.min(100, ((timerRemaining ?? 0) / (timerProjectMinutes * 60000)) * 100))}%`,
              }}
            />
          </div>
          <span>
            {timerExpired
              ? 'Move to next project'
              : formatRemaining(timerRemaining ?? 0)}
          </span>
        </div>
      )}
      <nav
        aria-label="Console tabs"
        className="flex flex-nowrap gap-0 overflow-x-auto px-2"
      >
        {PROJECT_TAB_NAMES.map((name) => {
          const count = tabCounts[name] ?? 0;
          if (count === 0 && name !== tabName && !isLoading)
            return (
              <span key={name} aria-hidden="true" className="sr-only">
                {TAB_LABELS[name]}
              </span>
            );
          return (
            <Link
              key={name}
              to="/projects/$pjcode/$tabSegment"
              params={{ pjcode, tabSegment: PROJECT_TAB_URL_SEGMENTS[name] }}
              data-tab={name}
              aria-current={name === tabName ? 'page' : undefined}
              className={`flex h-[41px] shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-[14px] py-[10px] text-[0.8125rem] leading-[1.2] text-[#8b949e] hover:bg-[#21262d] ${name === tabName ? 'border-[#2f81f7] bg-[rgba(47,129,247,0.15)] font-bold text-[#e6edf3]' : 'border-transparent font-medium'}`}
            >
              {TAB_LABELS[name]}
              <Badge data-testid="console-tab-badge">{count}</Badge>
            </Link>
          );
        })}
      </nav>
    </header>
  );
};

const formatRemaining = (milliseconds: number): string => {
  const seconds = Math.ceil(milliseconds / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
};

const formatSnapshotAge = (generatedAt: string, now: number): string | null => {
  const generatedAtMilliseconds = new Date(generatedAt).getTime();
  if (Number.isNaN(generatedAtMilliseconds)) return null;
  const ageSeconds = Math.max(
    0,
    Math.floor((now - generatedAtMilliseconds) / 1000),
  );
  return ageSeconds < 60
    ? `${ageSeconds}s ago`
    : `${Math.floor(ageSeconds / 60)}m ago`;
};
