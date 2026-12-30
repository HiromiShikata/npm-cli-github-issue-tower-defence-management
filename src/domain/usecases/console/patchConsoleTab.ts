import { IssueRepository } from '../adapter-interfaces/IssueRepository';
import { ConsoleTabsRepository } from '../adapter-interfaces/ConsoleTabsRepository';
import { Issue } from '../../entities/Issue';
import {
  AWAITING_OWNER_STATUS_NAME,
  FAILED_PREPARATION_STATUS_NAME,
} from '../../entities/WorkflowStatus';
import { ConsoleListItem, ConsoleTabName } from './GenerateConsoleListsUseCase';
import { computeBodyDigest } from './consoleBodyDigest';

const resolveConsoleTargetTab = (status: string): ConsoleTabName | null => {
  const lower = status.toLowerCase();
  if (lower === AWAITING_OWNER_STATUS_NAME.toLowerCase()) return 'prs';
  if (lower === FAILED_PREPARATION_STATUS_NAME.toLowerCase())
    return 'failed-preparation';
  return null;
};

export const patchConsoleTab = async (params: {
  consoleTabsRepository: ConsoleTabsRepository | null | undefined;
  issueRepository: Pick<IssueRepository, 'findRelatedOpenPRs'>;
  issue: Issue;
}): Promise<void> => {
  const { consoleTabsRepository, issueRepository, issue } = params;
  if (!consoleTabsRepository) return;
  const targetTabName = resolveConsoleTargetTab(issue.status ?? '');
  const relatedOpenPullRequestUrls: string[] =
    !issue.isPr && targetTabName !== null
      ? (await issueRepository.findRelatedOpenPRs(issue.url)).map(
          (pr) => pr.url,
        )
      : [];
  const item: ConsoleListItem = {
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
    nextActionDate:
      issue.nextActionDate === null ? null : issue.nextActionDate.toISOString(),
    nextActionHour: issue.nextActionHour,
    dependedIssueUrls: issue.dependedIssueUrls,
    labels: issue.labels,
    createdAt: issue.createdAt.toISOString(),
    updatedAt:
      issue.updatedAt === undefined ? null : issue.updatedAt.toISOString(),
    bodyDigest: computeBodyDigest(issue.body),
    relatedOpenPullRequestUrls,
  };
  consoleTabsRepository.patchIssueTabTransition({
    projectItemId: issue.itemId,
    item,
    targetTabName,
  });
};
