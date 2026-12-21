export type ConsoleColor =
  'GRAY' | 'BLUE' | 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'PINK' | 'PURPLE';

export type ConsoleListItem = {
  /** Row summary derived by the server from recent comments; null when the item has none. */
  executiveSummary?: string | null;
  number: number;
  title: string;
  url: string;
  repo: string;
  nameWithOwner: string;
  projectItemId: string;
  itemId: string;
  isPr: boolean;
  story: string;
  storyOptionId?: string | null;
  status: string | null;
  agent: string | null;
  agentOptionId?: string | null;
  nextActionDate: string | null;
  nextActionHour: number | null;
  dependedIssueUrls: string[];
  labels: string[];
  createdAt: string;
  updatedAt?: string | null;
  bodyDigest?: string;
  relatedOpenPullRequestUrls: string[];
  isClosed?: boolean;
};

export type ConsoleFieldOption = {
  id: string;
  name: string;
  color: ConsoleColor;
};

export type ConsoleStatusTab = {
  pjcode: string;
  generatedAt: string;
  statusOptions: ConsoleFieldOption[];
  agentOptions: ConsoleFieldOption[];
  storyOptions: ConsoleFieldOption[];
  storyOrder: string[];
  storyColors: Record<string, { color: ConsoleColor }>;
  items: ConsoleListItem[];
};

export type ConsoleQueuedTab = {
  pjcode: string;
  generatedAt: string;
  statusOptions: ConsoleFieldOption[];
  agentOptions: ConsoleFieldOption[];
  storyOptions: ConsoleFieldOption[];
  storyOrder: string[];
  storyColors: Record<string, { color: ConsoleColor }>;
  items: ConsoleListItem[];
};

export type ConsoleStoryColorSource = Record<
  string,
  ConsoleColor | { color: ConsoleColor }
>;

export type ConsoleIssueState = {
  state: string;
  merged: boolean;
  isPullRequest: boolean;
  title: string;
  stateReason: string;
};

export type ConsoleMergeableStatus = 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';

export type ConsolePullRequestStatus = {
  found: boolean;
  isConflicted: boolean;
  mergeableStatus: ConsoleMergeableStatus;
  isPassedAllCiJob: boolean;
  isCiStateSuccess: boolean;
  isBranchOutOfDate: boolean;
  missingRequiredCheckNames: string[];
};

export type ConsoleComment = {
  id: number;
  author: string;
  body: string;
  createdAt: string;
};

export type ConsoleCrossReferenceSource = {
  kind: 'issue' | 'pull_request';
  repositoryNameWithOwner: string;
  number: number;
  title: string;
  state: 'open' | 'closed' | 'merged';
  stateReason: 'completed' | 'not_planned' | null;
  url: string;
};

export type ConsoleCrossReference = {
  referencedAt: string;
  source: ConsoleCrossReferenceSource;
};

export type ConsoleChangedFile = {
  path: string;
  additions: number;
  deletions: number;
  status: string;
  patch: string | null;
  rawUrl: string | null;
};

export type ConsoleCommit = {
  sha: string;
  message: string;
  author: string;
  authoredAt: string;
};

export type ConsoleRelatedPullRequest = {
  url: string;
  branchName: string | null;
  createdAt: string;
  isDraft: boolean;
  isConflicted: boolean;
  mergeableStatus: ConsoleMergeableStatus;
  isPassedAllCiJob: boolean;
  isCiStateSuccess: boolean;
  isResolvedAllReviewComments: boolean;
  isBranchOutOfDate: boolean;
  missingRequiredCheckNames: string[];
  ciStatusAvailability: 'AVAILABLE' | 'UNAVAILABLE';
  summary: {
    title: string;
    body: string;
    additions: number;
    deletions: number;
    changedFiles: number;
  } | null;
};

export type ConsoleOverlayStatus = {
  name: string;
  color: ConsoleColor;
};

export type ConsoleOverlayStory = {
  id?: string;
  name: string;
  color: ConsoleColor;
};

export type ConsoleOverlayEntry = {
  done?: boolean;
  closedAtMs?: number;
  status?: ConsoleOverlayStatus;
  story?: ConsoleOverlayStory;
  ts: number;
  mode: ConsoleTabName;
};

export type ConsoleOverlayPatch = Partial<
  Omit<ConsoleOverlayEntry, 'ts' | 'mode' | 'closedAtMs'>
> & { closed?: true };

export type ConsoleOverlay = Record<string, ConsoleOverlayEntry>;

export type ConsoleTabName =
  | 'workflow-blocker'
  | 'prs'
  | 'failed-preparation'
  | 'todo-by-human'
  | 'queued'
  | 'stories';

export type ConsoleStoryEntry = {
  storyName: string;
  storyOptionId: string;
  color: ConsoleColor;
  description: string;
  openItemCount: number;
  storyViewUrl: string | null;
  items: ConsoleListItem[];
};

export type ConsoleTab = {
  name: ConsoleTabName;
  label: string;
  isNavigable?: boolean;
};

export const CONSOLE_TABS: ConsoleTab[] = [
  { name: 'todo-by-human', label: 'Todo by human' },
  { name: 'prs', label: 'Awaiting Owner' },
  { name: 'failed-preparation', label: 'Failed Preparation' },
  { name: 'workflow-blocker', label: 'Workflow Blocker' },
  { name: 'queued', label: 'Queued' },
  { name: 'stories', label: 'Stories', isNavigable: false },
];
