import type { Issue } from '../../entities/Issue';
import type { FieldOption, Project } from '../../entities/Project';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_WORKSPACE_STATUS_NAME,
  FAILED_PREPARATION_STATUS_NAME,
  LEGACY_TODO_STATUS_NAME,
  PREPARATION_STATUS_NAME,
  TODO_STATUS_NAME,
} from '../../entities/WorkflowStatus';
import { issueReactivationTriggerIsPending } from '../issueReactivationTriggerIsPending';
import { pullRequestReferencedIssueUrls } from '../pullRequestReferencedIssueUrls';
import { encodeForURI } from '../utils';
import { computeBodyDigest } from './consoleBodyDigest';
import { UpdateIssueStatusByLabelUseCase } from '../UpdateIssueStatusByLabelUseCase';
import { hasStatusLabelMismatch } from '../statusLabelMismatch';

export type ConsoleColor = FieldOption['color'];

export type ConsoleListItem = {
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
  updatedAt: string | null;
  bodyDigest: string;
  commentCount?: number;
  lastCommentId?: number | null;
  lastCommentUpdatedAt?: string | null;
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

export type ConsoleStoriesTab = {
  pjcode: string;
  generatedAt: string;
  statusOptions: ConsoleFieldOption[];
  agentOptions: ConsoleFieldOption[];
  stories: ConsoleStoryEntry[];
  storyOrder: string[];
  storyColors: Record<string, { color: ConsoleColor }>;
  defaultNameWithOwner: string | null;
};

export type ConsoleLists = {
  'workflow-blocker': ConsoleStatusTab;
  prs: ConsoleStatusTab;
  'failed-preparation': ConsoleStatusTab;
  'todo-by-human': ConsoleStatusTab;
  queued: ConsoleQueuedTab;
  stories: ConsoleStoriesTab;
};

export type GenerateConsoleListsInput = {
  project: Project;
  issues: Issue[];
  pjcode: string;
  assigneeLogin: string;
  generatedAt: string;
  workflowBlockerStoryName: string | null;
  urlOfStoryView: string | null;
  now: Date;
  defaultTaskNameWithOwner?: string | null;
  visibleAssigneeLogins?: string[] | null;
  relatedOpenPullRequestUrlsByIssueUrl?: Record<string, readonly string[]>;
};

const UNKNOWN_STORY_SORT_INDEX = 999999;

export class GenerateConsoleListsUseCase {
  run = (input: GenerateConsoleListsInput): ConsoleLists => {
    const {
      project,
      issues: allIssues,
      pjcode,
      assigneeLogin,
      generatedAt,
      workflowBlockerStoryName,
      urlOfStoryView,
      now,
      defaultTaskNameWithOwner,
      visibleAssigneeLogins,
      relatedOpenPullRequestUrlsByIssueUrl: warmedRelatedOpenPullRequestUrls,
    } = input;
    const issues = this.restrictToVisibleAssignees(
      allIssues,
      visibleAssigneeLogins,
    );

    const storyOptions = project.story ? project.story.stories : [];
    const storyOrder = storyOptions.map((option) => option.name);
    const statusOptions = project.status.statuses;
    const statusLabelTargetName = (issue: Issue): string | null => {
      if (!hasStatusLabelMismatch(issue)) {
        return null;
      }
      const statusLabel = issue.labels.find((label) =>
        label
          .toLowerCase()
          .startsWith(UpdateIssueStatusByLabelUseCase.STATUS_LABEL_PREFIX),
      );
      if (statusLabel === undefined) {
        return null;
      }
      const targetStatusName = statusLabel.slice(
        UpdateIssueStatusByLabelUseCase.STATUS_LABEL_PREFIX.length,
      );
      return (
        statusOptions.find(
          (statusOption) =>
            UpdateIssueStatusByLabelUseCase.normalizeStatus(
              statusOption.name,
            ) ===
            UpdateIssueStatusByLabelUseCase.normalizeStatus(targetStatusName),
        )?.name ?? null
      );
    };

    const relatedOpenPullRequestUrlsByIssueUrl =
      this.buildRelatedOpenPullRequestUrlsByIssueUrl(issues);
    for (const [issueUrl, relatedPullRequestUrls] of Object.entries(
      warmedRelatedOpenPullRequestUrls ?? {},
    )) {
      const existing = relatedOpenPullRequestUrlsByIssueUrl.get(issueUrl) ?? [];
      for (const relatedPullRequestUrl of relatedPullRequestUrls) {
        if (!existing.includes(relatedPullRequestUrl)) {
          existing.push(relatedPullRequestUrl);
        }
      }
      relatedOpenPullRequestUrlsByIssueUrl.set(issueUrl, existing);
    }

    const actionableIssues = issues.filter((issue) =>
      this.isActionable(issue, assigneeLogin),
    );

    const allAgentOptions = this.buildFieldOptions(
      project.agent?.options ?? [],
      [],
    );
    const allStoryOptions = this.buildFieldOptions(storyOptions, []);

    const buildStatusTabFromSource = (
      sourceIssues: Issue[],
      selector: (issue: Issue) => boolean,
      excludedStatusNames: string[],
    ): ConsoleStatusTab => ({
      pjcode,
      generatedAt,
      statusOptions: this.buildFieldOptions(statusOptions, excludedStatusNames),
      agentOptions: allAgentOptions,
      storyOptions: allStoryOptions,
      storyOrder,
      storyColors: this.buildStoryColorsObject(storyOptions),
      items: this.sortByStoryOrder(
        sourceIssues
          .filter(selector)
          .map((issue) =>
            this.projectItem(
              issue,
              relatedOpenPullRequestUrlsByIssueUrl.get(issue.url) ?? [],
            ),
          ),
        storyOrder,
      ),
    });

    const buildStatusTab = (
      selector: (issue: Issue) => boolean,
      excludedStatusNames: string[],
    ): ConsoleStatusTab =>
      buildStatusTabFromSource(actionableIssues, selector, excludedStatusNames);

    const openItemCountByStoryOptionId = new Map<string, number>();
    const itemsByStoryOptionId = new Map<string, ConsoleListItem[]>();
    for (const issue of issues) {
      const storyOptionId = issue.storyOptionId;
      if (storyOptionId != null) {
        if (!issue.isClosed) {
          openItemCountByStoryOptionId.set(
            storyOptionId,
            (openItemCountByStoryOptionId.get(storyOptionId) ?? 0) + 1,
          );
        }
        const storyItems = itemsByStoryOptionId.get(storyOptionId) ?? [];
        storyItems.push({
          ...this.projectItem(
            issue,
            relatedOpenPullRequestUrlsByIssueUrl.get(issue.url) ?? [],
          ),
          isClosed: issue.isClosed,
        });
        itemsByStoryOptionId.set(storyOptionId, storyItems);
      }
    }

    const defaultNameWithOwner =
      defaultTaskNameWithOwner != null
        ? defaultTaskNameWithOwner
        : (allIssues.find((issue) => issue.nameWithOwner !== '')
            ?.nameWithOwner ?? null);

    const storyEntries: ConsoleStoryEntry[] = storyOptions.map((option) => ({
      storyName: option.name,
      storyOptionId: option.id,
      color: option.color,
      description: option.description,
      openItemCount: openItemCountByStoryOptionId.get(option.id) ?? 0,
      storyViewUrl: urlOfStoryView
        ? `${urlOfStoryView}?sliceBy%5Bvalue%5D=${encodeForURI(option.name)}`
        : null,
      items: itemsByStoryOptionId.get(option.id) ?? [],
    }));

    return {
      'workflow-blocker': buildStatusTabFromSource(
        issues.filter((issue) => issue.isClosed === false),
        this.workflowBlockerSelector(workflowBlockerStoryName),
        ['done'],
      ),
      prs: buildStatusTabFromSource(
        issues.filter(
          (issue) =>
            !issue.isClosed &&
            issue.assignees.includes(assigneeLogin) &&
            issue.dependedIssueUrls.length === 0,
        ),
        (issue) =>
          issue.status !== null &&
          issue.status.toLowerCase() ===
            AWAITING_OWNER_STATUS_NAME.toLowerCase(),
        [AWAITING_OWNER_STATUS_NAME.toLowerCase(), 'done'],
      ),
      'failed-preparation': buildStatusTabFromSource(
        issues.filter(
          (issue) =>
            !issue.isClosed &&
            issue.assignees.includes(assigneeLogin) &&
            issue.nextActionDate === null &&
            issue.nextActionHour === null,
        ),
        (issue) => issue.status === FAILED_PREPARATION_STATUS_NAME,
        [
          'failed preparation',
          'done',
          'preparation',
          'icebox',
          'in tmux by human',
        ],
      ),
      'todo-by-human': buildStatusTab(
        (issue) =>
          issue.status === TODO_STATUS_NAME ||
          issue.status === LEGACY_TODO_STATUS_NAME ||
          statusLabelTargetName(issue) === TODO_STATUS_NAME ||
          statusLabelTargetName(issue) === LEGACY_TODO_STATUS_NAME,
        ['done'],
      ),
      queued: {
        pjcode,
        generatedAt,
        statusOptions: this.buildFieldOptions(statusOptions, []),
        agentOptions: allAgentOptions,
        storyOptions: allStoryOptions,
        storyOrder,
        storyColors: this.buildStoryColorsObject(storyOptions),
        items: this.sortByStoryOrder(
          issues
            .filter(
              (issue) =>
                !issue.isClosed &&
                issue.assignees.includes(assigneeLogin) &&
                (issue.status === AWAITING_WORKSPACE_STATUS_NAME ||
                  issue.status === PREPARATION_STATUS_NAME) &&
                !hasStatusLabelMismatch(issue) &&
                issue.dependedIssueUrls.length === 0 &&
                !issueReactivationTriggerIsPending(issue, now),
            )
            .map((issue) =>
              this.projectItem(
                issue,
                relatedOpenPullRequestUrlsByIssueUrl.get(issue.url) ?? [],
              ),
            ),
          storyOrder,
        ),
      },
      stories: {
        pjcode,
        generatedAt,
        statusOptions: this.buildFieldOptions(statusOptions, []),
        agentOptions: allAgentOptions,
        stories: storyEntries,
        storyOrder,
        storyColors: this.buildStoryColorsObject(storyOptions),
        defaultNameWithOwner,
      },
    };
  };

  private restrictToVisibleAssignees = (
    issues: Issue[],
    visibleAssigneeLogins: string[] | null | undefined,
  ): Issue[] => {
    if (visibleAssigneeLogins == null || visibleAssigneeLogins.length === 0) {
      return issues;
    }
    return issues.filter((issue) =>
      issue.assignees.some((login) => visibleAssigneeLogins.includes(login)),
    );
  };

  private isActionable = (issue: Issue, assigneeLogin: string): boolean =>
    issue.isClosed === false &&
    issue.assignees.includes(assigneeLogin) &&
    issue.dependedIssueUrls.length === 0 &&
    issue.nextActionDate === null &&
    issue.nextActionHour === null;

  private workflowBlockerSelector = (
    workflowBlockerStoryName: string | null,
  ): ((issue: Issue) => boolean) => {
    const target = workflowBlockerStoryName?.toLowerCase() ?? '';
    if (target === '') {
      return () => false;
    }
    return (issue: Issue): boolean =>
      issue.story !== null && issue.story.toLowerCase() === target;
  };

  private buildRelatedOpenPullRequestUrlsByIssueUrl = (
    issues: Issue[],
  ): Map<string, string[]> => {
    const urlsByIssueUrl = new Map<string, string[]>();
    for (const issue of issues) {
      if (!issue.isPr || issue.isClosed) {
        continue;
      }
      for (const referencedIssueUrl of pullRequestReferencedIssueUrls(issue)) {
        const existing = urlsByIssueUrl.get(referencedIssueUrl);
        if (existing === undefined) {
          urlsByIssueUrl.set(referencedIssueUrl, [issue.url]);
          continue;
        }
        if (!existing.includes(issue.url)) {
          existing.push(issue.url);
        }
      }
    }
    return urlsByIssueUrl;
  };

  private projectItem = (
    issue: Issue,
    relatedOpenPullRequestUrls: string[],
  ): ConsoleListItem => {
    return {
      number: issue.number,
      title: issue.title,
      url: issue.url,
      repo: issue.nameWithOwner,
      nameWithOwner: issue.nameWithOwner,
      projectItemId: issue.itemId,
      itemId: issue.itemId,
      isPr: issue.isPr,
      story: issue.story ?? '',
      storyOptionId: issue.storyOptionId ?? null,
      status: issue.status,
      agent: issue.agent,
      agentOptionId: issue.agentOptionId ?? null,
      nextActionDate:
        issue.nextActionDate === null
          ? null
          : issue.nextActionDate.toISOString(),
      nextActionHour: issue.nextActionHour,
      dependedIssueUrls: issue.dependedIssueUrls,
      labels: issue.labels,
      createdAt: issue.createdAt.toISOString(),
      updatedAt:
        issue.updatedAt === undefined ? null : issue.updatedAt.toISOString(),
      bodyDigest: computeBodyDigest(issue.body),
      commentCount: issue.commentCount,
      lastCommentId: issue.lastCommentId ?? null,
      lastCommentUpdatedAt: issue.lastCommentUpdatedAt?.toISOString() ?? null,
      relatedOpenPullRequestUrls,
    };
  };

  private buildFieldOptions = (
    options: FieldOption[],
    excludedLowerCaseNames: string[],
  ): ConsoleFieldOption[] =>
    options
      .filter(
        (option) => !excludedLowerCaseNames.includes(option.name.toLowerCase()),
      )
      .map((option) => ({
        id: option.id,
        name: option.name,
        color: option.color,
      }));

  private buildStoryColorsObject = (
    options: FieldOption[],
  ): Record<string, { color: ConsoleColor }> => {
    const result: Record<string, { color: ConsoleColor }> = {};
    for (const option of options) {
      result[option.id] = { color: option.color };
      result[option.name] = { color: option.color };
    }
    return result;
  };

  private sortByStoryOrder = (
    items: ConsoleListItem[],
    storyOrder: string[],
  ): ConsoleListItem[] => {
    const indexByStory = new Map(
      storyOrder.map((name, index) => [name, index]),
    );
    return items
      .map((item, position) => ({
        item,
        position,
        sortKey: indexByStory.get(item.story) ?? UNKNOWN_STORY_SORT_INDEX,
      }))
      .sort((a, b) => {
        if (a.sortKey !== b.sortKey) return a.sortKey - b.sortKey;
        if (a.item.story !== b.item.story)
          return a.item.story.localeCompare(b.item.story);
        return a.position - b.position;
      })
      .map((entry) => entry.item);
  };
}
