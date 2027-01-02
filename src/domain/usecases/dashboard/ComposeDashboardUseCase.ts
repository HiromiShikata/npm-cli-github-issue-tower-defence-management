import {
  CodexSevenDayWindowStatus,
  isCodexSevenDayWindowReset,
} from './CodexSevenDayWindowUseCase';
import { DashboardRow } from './GenerateDashboardRowUseCase';
import {
  HIGH_UTILIZATION_THRESHOLD,
  SevenDayWindowAggregate,
  TokenStatus,
  TokenStatusColor,
} from './GenerateTokenStatusUseCase';
import type { WorkerHostCredentialRejection } from '../workerHostCredentialRejection';

export const PROJECT_ROW_WIDTH_BUDGET = 43;

export type CloseEventCounts = {
  h1: number;
  h3: number;
  h5: number;
};

export type ComposeDashboardProject = {
  code: string;
  row: DashboardRow | null;
  closeEventCounts: CloseEventCounts;
  rowCapturedAt?: string | null;
};

export type ComposeDashboardDisk = {
  title: string;
  pct: number;
};

export type ComposeDashboardMachineStatus = {
  memPct: number | null;
  memAvailableMiB?: number | null;
  cpuPct: number | null;
  diskPct: number | null;
  disks?: ComposeDashboardDisk[] | null;
  load: [number, number, number] | null;
  cycleMinutes: number | null;
  diskWaitProcessCount: number | null;
  swapUsedPercent: number | null;
  hostname?: string | null;
  configuredName?: string | null;
  capturedAtMs?: number | null;
  runqueue?: ComposeDashboardRunqueue | null;
  ioPressureSome60?: number | null;
  workerCpuPct?: number | null;
  workerToolCallCount?: number | null;
};

export type ComposeDashboardRunqueue = {
  epochSeconds: number;
  minPerCpu: number;
  avgPerCpu: number;
};

export type ComposeDashboardRemoteMachine = {
  name: string;
  reachable: boolean;
  memPct: number | null;
  memAvailableMiB?: number | null;
  cpuPct: number | null;
  diskPct: number | null;
  load: [number, number, number] | null;
  diskWaitProcessCount: number | null;
  swapUsedPercent: number | null;
  hostname?: string | null;
  capturedAtMs?: number | null;
  runqueue?: ComposeDashboardRunqueue | null;
  ioPressureSome60?: number | null;
  workerCpuPct?: number | null;
  workerToolCallCount?: number | null;
};

export type ComposeDashboardInput = {
  projects: ComposeDashboardProject[];
  machineStatus: ComposeDashboardMachineStatus | null;
  remoteMachines?: ComposeDashboardRemoteMachine[] | null;
  tokens: TokenStatus[];
  sevenDayWindowAggregate?: SevenDayWindowAggregate | null;
  codexSevenDayWindows?: CodexSevenDayWindowStatus[] | null;
  codexRunningWorkerCount?: number | null;
  nowMs?: number;
  workerHostCredentialAlert?: WorkerHostCredentialRejection | null;
};

export const dashboardComposeInputHasProjectData = (
  input: ComposeDashboardInput,
): boolean => input.projects.some((project) => project.row !== null);

type ProjectColumn = {
  header: string;
  key: keyof DashboardRow;
};

const PROJECT_COLUMNS: ProjectColumn[] = [
  { header: 'td', key: 'todo' },
  { header: 'ao', key: 'qc' },
  { header: 'fl', key: 'fail' },
  { header: 'pp', key: 'pr' },
  { header: 'ws', key: 'ws' },
  { header: 'dp', key: 'dep' },
];

const PROJECT_COLUMN_WIDTH = 2;

const PREPARATION_COLUMN_WIDTH = 3;

const STORY_COLOR_COLUMNS: ProjectColumn[] = [
  { header: '🔴', key: 'humanPendingRed' },
  { header: '🟡', key: 'humanPendingYellow' },
];

const STORY_COLOR_COLUMN_VALUE_WIDTH = 2;

type CloseCountColumn = {
  header: string;
  key: keyof CloseEventCounts;
};

const CLOSE_COUNT_COLUMNS: CloseCountColumn[] = [
  { header: '1h', key: 'h1' },
  { header: '3h', key: 'h3' },
  { header: '5h', key: 'h5' },
];

const CLOSE_COUNT_COLUMN_WIDTH = 2;

export const STATUS_DOT_DISPLAY_WIDTH = 2;

const SEVERITY_BLANK = ' '.repeat(STATUS_DOT_DISPLAY_WIDTH);

const TOKEN_NAME_WIDTH = 2;

export const TOKEN_UTILIZATION_WIDTH = 2;

const TOKEN_RESET_WIDTH = 7;

const TOKEN_SEGMENT_SEPARATOR = ' ';

const TOKEN_COLOR_DOT: Record<TokenStatusColor, string> = {
  G: '🟢',
  Y: '🟡',
  K: '⚪',
  R: '🔴',
};

const MACHINE_MEMORY_INDEX = 0;
const MACHINE_DISK_INDEX = 1;
const MACHINE_SYSTEM_DISK_INDEX = 2;
const MACHINE_RUNQUEUE_AVERAGE_INDEX = 7;
const MACHINE_WORKER_TOOL_CALL_INDEX = 10;
const RUNQUEUE_BASE_SLICE_MS = 2.8;
const RUNQUEUE_YELLOW_DRAIN_MS = 5000;
const RUNQUEUE_RED_DRAIN_MS = 10000;
const PERCENT_YELLOW_LIMIT = 80;
const PERCENT_RED_LIMIT = 90;
const MEMORY_AVAILABLE_YELLOW_LIMIT_MIB = 10240;
const MEMORY_AVAILABLE_RED_LIMIT_MIB = 5120;
const RUNQUEUE_STALENESS_LIMIT_MS = 5000;

const padEnd = (value: string, width: number, fill: string): string => {
  let result = value;
  while (result.length < width) {
    result = result + fill;
  }
  return result;
};

const padStart = (value: string, width: number): string => {
  let result = value;
  while (result.length < width) {
    result = ' ' + result;
  }
  return result;
};

const padStartZero = (value: string, width: number): string => {
  let result = value;
  while (result.length < width) {
    result = '0' + result;
  }
  return result;
};

export const formatElapsedMinutes = (elapsedMs: number): string => {
  const totalMinutes = Math.floor(elapsedMs / 60000);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
};

export const roundHalfToEven = (value: number): number => {
  const floor = Math.floor(value);
  const difference = value - floor;
  if (difference < 0.5) {
    return floor;
  }
  if (difference > 0.5) {
    return floor + 1;
  }
  return floor % 2 === 0 ? floor : floor + 1;
};

export const formatResetCountdown = (totalSeconds: number): string => {
  if (totalSeconds < 0) {
    return '0d00h00';
  }
  const whole = Math.trunc(totalSeconds);
  const days = Math.trunc(whole / 86400);
  const afterDays = whole % 86400;
  const hours = Math.trunc(afterDays / 3600);
  const minutes = Math.trunc((afterDays % 3600) / 60);
  return `${days}d${padStartZero(String(hours), 2)}h${padStartZero(
    String(minutes),
    2,
  )}`;
};

const capTwoDigits = (value: number): string =>
  value > 99 ? '99' : String(value);

const capThreeDigits = (value: number): string =>
  value > 999 ? '999' : String(value);

const projectColumnWidth = (column: ProjectColumn): number =>
  column.key === 'pr' ? PREPARATION_COLUMN_WIDTH : PROJECT_COLUMN_WIDTH;

const formatProjectColumnValue = (
  column: ProjectColumn,
  value: number,
): string =>
  column.key === 'pr' ? capThreeDigits(value) : capTwoDigits(value);

const padEndByCodePoint = (value: string, width: number): string =>
  value + ' '.repeat(Math.max(0, width - [...value].length));

export const formatComposedAtStamp = (composedAtMs: number): string => {
  const composedAt = new Date(composedAtMs);
  const hours = padStartZero(String(composedAt.getUTCHours()), 2);
  const minutes = padStartZero(String(composedAt.getUTCMinutes()), 2);
  return `${hours}:${minutes}`;
};

export const deriveServerRowLabel = (
  hostname: string | null,
  fallbackName: string,
): string => {
  const firstLabel = hostname?.split('.')[0] ?? '';
  if (/^\d{6}$/.test(firstLabel)) return firstLabel.slice(2);
  return fallbackName === '' ? '-' : [...fallbackName].slice(0, 4).join('');
};

export const formatMachineStatusLines = (
  machineStatus: ComposeDashboardMachineStatus | null,
  remoteMachines: ComposeDashboardRemoteMachine[] | null = null,
  composedAtMs: number,
): string[] => {
  const remoteRows = remoteMachines ?? [];
  const rowNames = [
    deriveServerRowLabel(
      machineStatus?.hostname ?? null,
      machineStatus?.configuredName ?? '',
    ),
    ...remoteRows.map((remote) =>
      deriveServerRowLabel(remote.hostname ?? null, remote.name),
    ),
  ];
  const nameWidth = Math.max(4, ...rowNames.map((name) => [...name].length));
  const showWorkerColumns =
    machineStatus?.workerCpuPct !== undefined ||
    machineStatus?.workerToolCallCount !== undefined ||
    remoteRows.some(
      (remote) =>
        remote.workerCpuPct !== undefined ||
        remote.workerToolCallCount !== undefined,
    );
  const machineColumnWidth = (index: number): number => {
    if (!showWorkerColumns) return index >= 3 && index <= 5 ? 3 : 2;
    if (index >= 3 && index <= 5) return 3;
    if (index === 6) return 1;
    return index === MACHINE_WORKER_TOOL_CALL_INDEX ? 3 : 2;
  };
  const header =
    padEndByCodePoint(
      formatComposedAtStamp(composedAtMs),
      STATUS_DOT_DISPLAY_WIDTH + nameWidth,
    ) +
    (showWorkerColumns
      ? ['M', 'D', 'S', 'LA', '', '', 'rn', 'ra', 'io', 'wk', 'tl']
      : ['M', 'D', 'S', 'LA', '', '', 'rn', 'ra', 'io']
    )
      .map(
        (label, index) =>
          `${showWorkerColumns && index === 6 ? '' : ' '}${padStart(
            label,
            machineColumnWidth(index),
          )}`,
      )
      .join('');
  const formatValue = (
    value: number | null,
    width: number,
    rounded: boolean,
  ): string => {
    if (value === null) return padStart('?', width);
    const displayValue = rounded ? roundHalfToEven(value) : value;
    const maximum = width === 1 ? 9 : width === 3 ? 999 : 99;
    return padStart(
      String(Math.min(Math.max(displayValue, 0), maximum)),
      width,
    );
  };
  const formatToolCallCount = (value: number | null): string => {
    if (value === null) return padStart('?', 3);
    const thousands = Math.min(Math.round(value / 1000), 99);
    return padStart(`${thousands}K`, 3);
  };
  const formatRow = (
    name: string,
    values: Array<number | string | null>,
    statusMark: string | null,
    memAvailableMiB: number | null,
  ): string => {
    const percentValues = [
      ...(memAvailableMiB === null ? [values[MACHINE_MEMORY_INDEX]] : []),
      values[MACHINE_DISK_INDEX],
      values[MACHINE_SYSTEM_DISK_INDEX],
    ];
    const hasPercentAtLeast = (limit: number): boolean =>
      percentValues.some(
        (value) => typeof value === 'number' && value >= limit,
      );
    const runqueueAverage = values[MACHINE_RUNQUEUE_AVERAGE_INDEX];
    const queueDrainTimeMs =
      typeof runqueueAverage === 'number'
        ? runqueueAverage * RUNQUEUE_BASE_SLICE_MS
        : null;
    const red =
      statusMark === null &&
      ((memAvailableMiB !== null
        ? memAvailableMiB < MEMORY_AVAILABLE_RED_LIMIT_MIB
        : hasPercentAtLeast(PERCENT_RED_LIMIT)) ||
        (queueDrainTimeMs !== null &&
          queueDrainTimeMs >= RUNQUEUE_RED_DRAIN_MS));
    const yellow =
      statusMark === null &&
      !red &&
      ((memAvailableMiB !== null
        ? memAvailableMiB < MEMORY_AVAILABLE_YELLOW_LIMIT_MIB
        : hasPercentAtLeast(PERCENT_YELLOW_LIMIT)) ||
        (queueDrainTimeMs !== null &&
          queueDrainTimeMs >= RUNQUEUE_YELLOW_DRAIN_MS));
    const statusDot = statusMark ?? (red ? '🔴' : yellow ? '🟡' : '🟢');
    const paddedName = padEndByCodePoint(name, nameWidth);
    const visibleValues = showWorkerColumns ? values : values.slice(0, 9);
    const formattedValues = visibleValues
      .map((value, index) => {
        const width = machineColumnWidth(index);
        const text =
          index === MACHINE_WORKER_TOOL_CALL_INDEX
            ? formatToolCallCount(typeof value === 'number' ? value : null)
            : typeof value === 'string'
              ? padStart(value, width)
              : formatValue(value, width, index >= 3);
        return ` ${text}`;
      })
      .join('');
    return `${statusDot}${paddedName}${formattedValues}`;
  };
  const mainDisk =
    machineStatus?.disks?.find((disk) => disk.title === 'S')?.pct ?? null;
  const freshRunqueue = (
    status: ComposeDashboardMachineStatus | ComposeDashboardRemoteMachine,
  ): ComposeDashboardRunqueue | null => {
    const runqueue: ComposeDashboardRunqueue | null = status.runqueue ?? null;
    const capturedAtMs: number | null = status.capturedAtMs ?? null;
    if (runqueue === null || capturedAtMs === null) return null;
    return capturedAtMs - runqueue.epochSeconds * 1000 >
      RUNQUEUE_STALENESS_LIMIT_MS
      ? null
      : runqueue;
  };
  const mainRunqueue =
    machineStatus === null ? null : freshRunqueue(machineStatus);
  const mainValues =
    machineStatus === null
      ? [null, null, null, null, null, null, '-', '-', '-', null, null]
      : [
          machineStatus.memPct,
          machineStatus.diskPct,
          mainDisk === null ? '-' : mainDisk,
          ...(machineStatus.load ?? [null, null, null]),
          mainRunqueue?.minPerCpu ?? '-',
          mainRunqueue?.avgPerCpu ?? '-',
          machineStatus.ioPressureSome60 ?? '-',
          machineStatus.workerCpuPct ?? null,
          machineStatus.workerToolCallCount ?? null,
        ];
  const lines = [
    header,
    formatRow(
      rowNames[0],
      mainValues,
      machineStatus === null ? '🔴' : null,
      machineStatus?.memAvailableMiB ?? null,
    ),
  ];
  for (const [index, remote] of remoteRows.entries()) {
    const capturedAtMs = remote.capturedAtMs ?? null;
    const ageMs = capturedAtMs === null ? null : composedAtMs - capturedAtMs;
    const isFreshStale =
      showWorkerColumns &&
      !remote.reachable &&
      ageMs !== null &&
      ageMs >= 0 &&
      ageMs <= 10 * 60000;
    const hasUsableValues = remote.reachable || isFreshStale;
    const remoteValues = hasUsableValues
      ? [
          remote.memPct,
          remote.diskPct,
          '-',
          ...(remote.load ?? [null, null, null]),
          freshRunqueue(remote)?.minPerCpu ?? '-',
          freshRunqueue(remote)?.avgPerCpu ?? '-',
          remote.ioPressureSome60 ?? '-',
          remote.workerCpuPct ?? null,
          remote.workerToolCallCount ?? null,
        ]
      : showWorkerColumns
        ? [null, null, '-', null, null, null, null, null, null, null, null]
        : [null, null, null, null, null, null, '-', '-', '-'];
    const remoteStatusMark = showWorkerColumns
      ? isFreshStale
        ? padStart(String(Math.min(Math.floor((ageMs ?? 0) / 60000), 99)), 2)
        : hasUsableValues
          ? null
          : '🔴'
      : remote.reachable
        ? null
        : '🔴';
    lines.push(
      formatRow(
        rowNames[index + 1],
        remoteValues,
        remoteStatusMark,
        remote.memAvailableMiB ?? null,
      ),
    );
  }
  return lines;
};

export const formatProjectTotalLine = (
  projects: ComposeDashboardProject[],
): string => {
  const head = ' '.repeat(STATUS_DOT_DISPLAY_WIDTH + 2);
  const validRows = projects
    .map((p) => p.row)
    .filter((row): row is DashboardRow => row !== null);
  const cells = PROJECT_COLUMNS.map((column) => {
    const total = validRows.reduce((sum, row) => sum + row[column.key], 0);
    return (
      ' ' +
      padStart(
        formatProjectColumnValue(column, total),
        projectColumnWidth(column),
      )
    );
  }).join('');
  const storyColorCells = STORY_COLOR_COLUMNS.map((column) => {
    const total = validRows.reduce((sum, row) => sum + row[column.key], 0);
    return ' ' + padStart(capTwoDigits(total), STORY_COLOR_COLUMN_VALUE_WIDTH);
  }).join('');
  const closeCountCells = CLOSE_COUNT_COLUMNS.map((column) => {
    const total = projects.reduce(
      (sum, p) => sum + p.closeEventCounts[column.key],
      0,
    );
    return ' ' + padStart(capTwoDigits(total), CLOSE_COUNT_COLUMN_WIDTH);
  }).join('');
  return head + cells + storyColorCells + closeCountCells;
};

export const formatProjectHeaderLine = (): string => {
  const head = ' '.repeat(STATUS_DOT_DISPLAY_WIDTH) + 'pj ';
  const columns = PROJECT_COLUMNS.map(
    (column, index) =>
      (index === 0 ? '' : ' ') +
      padStart(column.header, projectColumnWidth(column)),
  ).join('');
  const storyColumns = STORY_COLOR_COLUMNS.map(
    (column) => ' ' + column.header,
  ).join('');
  const closeCountColumns = CLOSE_COUNT_COLUMNS.map(
    (column) => ' ' + padStart(column.header, CLOSE_COUNT_COLUMN_WIDTH),
  ).join('');
  return head + columns + storyColumns + closeCountColumns;
};

const severityDot = (row: DashboardRow): string => {
  if (row.blocker >= 2) {
    return '🔴';
  }
  if (row.blocker === 1) {
    return '🟣';
  }
  if (row.qc >= 15 || row.fail >= 5) {
    return '🟠';
  }
  if (row.qc >= 10 || row.fail >= 3) {
    return '🟡';
  }
  return '🟢';
};

export const formatProjectRowLine = (
  project: ComposeDashboardProject,
  nowMs?: number,
): string => {
  const mark = project.row === null ? SEVERITY_BLANK : severityDot(project.row);
  const cells = PROJECT_COLUMNS.map((column, index) => {
    const cell =
      project.row === null
        ? '--'
        : formatProjectColumnValue(column, project.row[column.key]);
    return (
      (index === 0 ? '' : ' ') + padStart(cell, projectColumnWidth(column))
    );
  }).join('');
  const storyColorCells = STORY_COLOR_COLUMNS.map((column) => {
    const cell =
      project.row === null ? '--' : capTwoDigits(project.row[column.key]);
    return ' ' + padStart(cell, STORY_COLOR_COLUMN_VALUE_WIDTH);
  }).join('');
  const closeCountCells = CLOSE_COUNT_COLUMNS.map((column) => {
    const cell = capTwoDigits(project.closeEventCounts[column.key]);
    return ' ' + padStart(cell, CLOSE_COUNT_COLUMN_WIDTH);
  }).join('');
  const capturedAt = project.rowCapturedAt ?? null;
  const ageSuffix =
    capturedAt !== null && nowMs !== undefined
      ? (() => {
          const elapsed = nowMs - new Date(capturedAt).getTime();
          if (isNaN(elapsed) || elapsed < 0) return '';
          const age = formatElapsedMinutes(elapsed);
          return ` ${age}`;
        })()
      : '';
  return (
    mark +
    padEnd(project.code, 2, ' ') +
    ' ' +
    cells +
    storyColorCells +
    closeCountCells +
    ageSuffix
  );
};

const formatUtilization = (percent: number | null): string =>
  padStart(
    percent === null ? '?' : String(Math.min(percent, 99)),
    TOKEN_UTILIZATION_WIDTH,
  );

const formatReset = (
  resetSeconds: number | null,
  utilizationPercent: number | null,
): string =>
  resetSeconds === null
    ? utilizationPercent === null
      ? padEnd('?', TOKEN_RESET_WIDTH, ' ')
      : padEnd('--', TOKEN_RESET_WIDTH, ' ')
    : formatResetCountdown(resetSeconds);

const tokenSortKey = (token: TokenStatus): [number, number] =>
  token.sevenDayResetSeconds === null
    ? [1, 0]
    : [0, token.sevenDayResetSeconds];

const sortTokens = (tokens: TokenStatus[]): TokenStatus[] =>
  tokens
    .map((token, index) => ({ token, index }))
    .sort((left, right) => {
      const leftKey = tokenSortKey(left.token);
      const rightKey = tokenSortKey(right.token);
      if (leftKey[0] !== rightKey[0]) {
        return leftKey[0] - rightKey[0];
      }
      if (leftKey[1] !== rightKey[1]) {
        return leftKey[1] - rightKey[1];
      }
      return left.index - right.index;
    })
    .map((entry) => entry.token);

const joinTokenRowSegments = (segments: string[]): string =>
  segments.join(TOKEN_SEGMENT_SEPARATOR);

export const SEVEN_DAY_UTILIZATION_COLUMN_START =
  STATUS_DOT_DISPLAY_WIDTH + TOKEN_NAME_WIDTH + TOKEN_SEGMENT_SEPARATOR.length;

export const TOKEN_SESSION_COLUMN_START =
  SEVEN_DAY_UTILIZATION_COLUMN_START +
  TOKEN_UTILIZATION_WIDTH +
  TOKEN_SEGMENT_SEPARATOR.length +
  TOKEN_RESET_WIDTH +
  TOKEN_SEGMENT_SEPARATOR.length;

export const formatTokenSectionHeaderLine = (): string =>
  padEnd('', SEVEN_DAY_UTILIZATION_COLUMN_START, ' ') +
  padEnd('7d', TOKEN_UTILIZATION_WIDTH, ' ') +
  TOKEN_SEGMENT_SEPARATOR +
  padStart('reset', TOKEN_RESET_WIDTH) +
  TOKEN_SEGMENT_SEPARATOR +
  padStart('pp', PREPARATION_COLUMN_WIDTH) +
  TOKEN_SEGMENT_SEPARATOR +
  'h' +
  TOKEN_SEGMENT_SEPARATOR +
  padStart('sa', PREPARATION_COLUMN_WIDTH) +
  TOKEN_SEGMENT_SEPARATOR +
  padStart('sx', PREPARATION_COLUMN_WIDTH);

const UNAVAILABLE_SUBAGENT_COUNT_TEXT = '-';

const formatSubagentCount = (count: number | null): string =>
  count === null
    ? padStart(UNAVAILABLE_SUBAGENT_COUNT_TEXT, PREPARATION_COLUMN_WIDTH)
    : padStart(capThreeDigits(count), PREPARATION_COLUMN_WIDTH);

const sumSubagentCounts = (counts: (number | null)[]): number | null =>
  counts.some((count) => count === null)
    ? null
    : counts.reduce<number>((sum, count) => sum + (count ?? 0), 0);

export const formatTokenSessionTotalLine = (
  tokens: TokenStatus[],
  runningCodexWorkerCount: number | null,
): string | null => {
  const codexWorkerCount = runningCodexWorkerCount ?? 0;
  if (tokens.length === 0 && codexWorkerCount === 0) {
    return null;
  }
  const totalPrep =
    tokens.reduce((sum, t) => sum + t.prep, 0) + codexWorkerCount;
  const totalHum = tokens.reduce((sum, t) => sum + t.hum, 0);
  const totalClaudeSubagents = sumSubagentCounts(
    tokens.map((token) => token.claudeSubagentCount),
  );
  const totalCodexSubagents = sumSubagentCounts(
    tokens.map((token) => token.codexSubagentCount),
  );
  return (
    padEnd('', TOKEN_SESSION_COLUMN_START, ' ') +
    padStart(capThreeDigits(totalPrep), PREPARATION_COLUMN_WIDTH) +
    ' ' +
    capTwoDigits(totalHum) +
    ' ' +
    formatSubagentCount(totalClaudeSubagents) +
    ' ' +
    formatSubagentCount(totalCodexSubagents)
  );
};

export const formatSevenDayWindowAggregateLine = (
  aggregate: SevenDayWindowAggregate | null,
): string | null => {
  if (aggregate === null) {
    return null;
  }
  const usedPercent = roundHalfToEven(aggregate.usedPercent);
  const includedCountSuffix =
    aggregate.includedTokenCount === aggregate.totalTokenCount
      ? ''
      : ` (${aggregate.includedTokenCount})`;
  return (
    padEnd('', SEVEN_DAY_UTILIZATION_COLUMN_START, ' ') +
    formatUtilization(usedPercent) +
    includedCountSuffix
  );
};

const formatTokenName = (name: string): string =>
  padEnd(name.slice(-TOKEN_NAME_WIDTH), TOKEN_NAME_WIDTH, '_');

export const formatTokenRowLine = (token: TokenStatus): string => {
  const dot = TOKEN_COLOR_DOT[token.color];
  const name = formatTokenName(token.name);
  const sevenDayUtilization = formatUtilization(
    token.sevenDayUtilizationPercent,
  );
  const sevenDayReset = formatReset(
    token.sevenDayResetSeconds,
    token.sevenDayUtilizationPercent,
  );
  const prep = padStart(capThreeDigits(token.prep), PREPARATION_COLUMN_WIDTH);
  const hum = capTwoDigits(token.hum);
  const claudeSubagentCount = formatSubagentCount(token.claudeSubagentCount);
  const codexSubagentCount = formatSubagentCount(token.codexSubagentCount);
  return joinTokenRowSegments([
    `${dot}${name}`,
    sevenDayUtilization,
    sevenDayReset,
    prep,
    hum,
    claudeSubagentCount,
    codexSubagentCount,
  ]);
};

const CODEX_DEFAULT_HOME = '.codex';

const CODEX_DEFAULT_TOKEN_NAME = 'cx';

const CODEX_PLACEHOLDER_WINDOW: CodexSevenDayWindowStatus = {
  codexHome: CODEX_DEFAULT_HOME,
  state: 'no-data',
  usedPercent: null,
  resetsAtEpochSeconds: null,
  capturedAt: null,
  errorMessage: null,
};

const isCodexWindowResetPassed = (
  window: CodexSevenDayWindowStatus,
  nowEpochSeconds: number,
): boolean =>
  window.resetsAtEpochSeconds !== null &&
  isCodexSevenDayWindowReset(window.resetsAtEpochSeconds, nowEpochSeconds);

const codexSevenDayTokenColorAt = (
  window: CodexSevenDayWindowStatus,
  nowEpochSeconds: number,
): TokenStatusColor => {
  if (window.state !== 'observed' || window.usedPercent === null) {
    return 'Y';
  }
  if (isCodexWindowResetPassed(window, nowEpochSeconds)) {
    return 'G';
  }
  if (window.usedPercent >= 100) {
    return 'K';
  }
  if (window.usedPercent / 100 >= HIGH_UTILIZATION_THRESHOLD) {
    return 'Y';
  }
  return 'G';
};

export const codexSevenDayTokenColor = (
  window: CodexSevenDayWindowStatus,
): TokenStatusColor =>
  codexSevenDayTokenColorAt(window, Math.floor(Date.now() / 1000));

const formatCodexUtilization = (
  window: CodexSevenDayWindowStatus,
  nowEpochSeconds: number,
): string => {
  if (window.state !== 'observed' || window.usedPercent === null) {
    return formatUtilization(null);
  }
  if (isCodexWindowResetPassed(window, nowEpochSeconds)) {
    return formatUtilization(0);
  }
  return padStart(
    String(Math.min(roundHalfToEven(window.usedPercent), 99)),
    TOKEN_UTILIZATION_WIDTH,
  );
};

const formatCodexReset = (
  window: CodexSevenDayWindowStatus,
  nowEpochSeconds: number,
): string => {
  if (window.state !== 'observed' || window.resetsAtEpochSeconds === null) {
    return formatReset(null, null);
  }
  if (isCodexWindowResetPassed(window, nowEpochSeconds)) {
    return formatReset(null, 0);
  }
  return formatResetCountdown(window.resetsAtEpochSeconds - nowEpochSeconds);
};

export const formatCodexTokenRowLine = (
  window: CodexSevenDayWindowStatus,
  options: { nowMs: number; runningCodexWorkerCount: number | null },
): string => {
  const nowEpochSeconds = Math.floor(options.nowMs / 1000);
  const dot =
    TOKEN_COLOR_DOT[codexSevenDayTokenColorAt(window, nowEpochSeconds)];
  const name =
    window.codexHome === CODEX_DEFAULT_HOME
      ? CODEX_DEFAULT_TOKEN_NAME
      : formatTokenName(window.codexHome);
  const prep =
    options.runningCodexWorkerCount === null
      ? padStart('?', PREPARATION_COLUMN_WIDTH)
      : padStart(
          capThreeDigits(options.runningCodexWorkerCount),
          PREPARATION_COLUMN_WIDTH,
        );
  const row = joinTokenRowSegments([
    `${dot}${name}`,
    formatCodexUtilization(window, nowEpochSeconds),
    formatCodexReset(window, nowEpochSeconds),
    prep,
    '-',
  ]);
  if (window.capturedAt === null) {
    return row;
  }
  return `${row} ${formatElapsedMinutes(
    options.nowMs - Date.parse(window.capturedAt),
  )}`;
};

export const formatCodexSevenDayWindowLines = (
  windows: CodexSevenDayWindowStatus[] | null,
  options: { nowMs: number; runningCodexWorkerCount: number | null },
): string[] => {
  if (windows === null) {
    return [];
  }
  const rows = windows.length === 0 ? [CODEX_PLACEHOLDER_WINDOW] : windows;
  return rows.map((window) => formatCodexTokenRowLine(window, options));
};

const wrapLine = (line: string): string =>
  `<tt>${line.replace(/ /g, '&nbsp;')}</tt><br>`;

export class ComposeDashboardUseCase {
  run = (input: ComposeDashboardInput): string => {
    const nowMs = input.nowMs;
    const statsLines = formatMachineStatusLines(
      input.machineStatus,
      input.remoteMachines ?? null,
      input.nowMs ?? Date.now(),
    );
    const projectLines = [
      formatProjectTotalLine(input.projects),
      formatProjectHeaderLine(),
      ...input.projects.map((project) => formatProjectRowLine(project, nowMs)),
    ];
    const sortedTokens = sortTokens(input.tokens);
    const tokenLines = sortedTokens.map((token) => formatTokenRowLine(token));
    const aggregateLine = formatSevenDayWindowAggregateLine(
      input.sevenDayWindowAggregate ?? null,
    );
    const runningCodexWorkerCount = input.codexRunningWorkerCount ?? null;
    const sessionTotalLine = formatTokenSessionTotalLine(
      sortedTokens,
      runningCodexWorkerCount,
    );
    const aggrTotalLines = (() => {
      if (aggregateLine !== null && sessionTotalLine !== null) {
        const aggrPadded = padEnd(
          aggregateLine,
          TOKEN_SESSION_COLUMN_START,
          ' ',
        );
        return [
          aggrPadded + sessionTotalLine.slice(TOKEN_SESSION_COLUMN_START),
          formatTokenSectionHeaderLine(),
        ];
      }
      if (aggregateLine !== null) {
        return [aggregateLine, formatTokenSectionHeaderLine()];
      }
      if (sessionTotalLine !== null) {
        return ['', sessionTotalLine, formatTokenSectionHeaderLine()];
      }
      return [''];
    })();
    const codexLines = formatCodexSevenDayWindowLines(
      input.codexSevenDayWindows ?? null,
      {
        nowMs: input.nowMs ?? Date.now(),
        runningCodexWorkerCount,
      },
    );
    const lines = [
      ...statsLines,
      ...projectLines,
      ...aggrTotalLines,
      ...tokenLines,
      ...codexLines,
    ];
    const composedOutput =
      lines.map((line) => wrapLine(line)).join('\n') + '\n';
    if (
      input.workerHostCredentialAlert === null ||
      input.workerHostCredentialAlert === undefined
    ) {
      return composedOutput;
    }
    const alertLine = `ALERT worker host ${input.workerHostCredentialAlert.hostName}: GitHub credential rejected (aw exit ${input.workerHostCredentialAlert.exitCode}) at ${input.workerHostCredentialAlert.occurredAt}`;
    return `${alertLine}\n${composedOutput}`;
  };
}
