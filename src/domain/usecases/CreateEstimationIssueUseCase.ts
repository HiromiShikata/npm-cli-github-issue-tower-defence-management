import { Issue } from '../entities/Issue';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { createErrorAggregate } from './isTransientApiError';
import { Project } from '../entities/Project';
import { Member } from '../entities/Member';
import { DateRepository } from './adapter-interfaces/DateRepository';
import {
  isStoryOptionOwnedByIssueTitle,
  StoryObjectMap,
} from '../entities/StoryObjectMap';
import { encodeForURI } from './utils';
import { ICEBOX_STATUS_NAME } from '../entities/WorkflowStatus';
import {
  commentCreateWithDedupRetry,
  realSleep,
  Sleep,
} from '../services/commentCreateWithDedupRetry';
import { StaleProjectItemError } from './SetupTowerDefenceProjectUseCase';
import { ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX } from './estimationFieldClearedCommentSuffix';

export { ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX };

export class CreateEstimationIssueUseCase {
  constructor(
    readonly issueRepository: Pick<
      IssueRepository,
      | 'createNewIssue'
      | 'clearProjectField'
      | 'createComment'
      | 'getIssueOrPullRequestComments'
    >,
    readonly dateRepository: Pick<DateRepository, 'formatDateWithDayOfWeek'>,
    private readonly sleep: Sleep = realSleep,
  ) {}

  run = async (input: {
    targetDates: Date[];
    project: Project;
    issues: Issue[];
    cacheUsed: boolean;
    manager: Member['name'];
    org: string;
    repo: string;
    urlOfStoryView: string;
    storyObjectMap: StoryObjectMap;
  }): Promise<void> => {
    const story = input.project.story;
    if (
      !story ||
      !input.targetDates.find(
        (targetDate) =>
          targetDate.getUTCHours() === 7 && targetDate.getUTCMinutes() === 0,
      )
    ) {
      return;
    }
    const targetDate = input.targetDates[input.targetDates.length - 1];
    if (!targetDate) {
      return;
    }
    if (targetDate.getUTCDay() === 0 || targetDate.getUTCDay() === 6) {
      return;
    }

    const failedIssueDescriptions: string[] = [];
    const failures: unknown[] = [];
    const allOptionNames = (story.stories ?? []).map(
      (storyOption) => storyOption.name,
    );
    for (const story of input.project.story?.stories || []) {
      const storyIssue = input.issues.find((issue) =>
        isStoryOptionOwnedByIssueTitle({
          optionName: story.name,
          issueTitle: issue.title,
          allOptionNames,
        }),
      );
      const storyObject = input.storyObjectMap.get(story.id);
      if (story.name.startsWith('regular / ')) {
        continue;
      } else if (!storyIssue || !storyObject) {
        if (story.color === 'GRAY') {
          continue;
        }
        throw new Error(`Story issue not found: ${story.name}`);
      } else if (!storyIssue.labels.includes('story:action:schedule-control')) {
        continue;
      }
      const estimationMinutesField = input.project.remainingEstimationMinutes;
      const completionDate50PercentConfidenceField =
        input.project.completionDate50PercentConfidence;
      const assignees: Set<Member['name']> = new Set();
      for (const issueInStory of storyObject.issues) {
        if (
          issueInStory.isClosed ||
          issueInStory.isPr ||
          issueInStory.labels.includes('story') ||
          issueInStory.status === ICEBOX_STATUS_NAME
        ) {
          continue;
        }
        if (
          estimationMinutesField &&
          !!issueInStory.estimationMinutes &&
          issueInStory.estimationMinutes > 0
        ) {
          await this.createCommentWithDedup(
            issueInStory,
            `\`${estimationMinutesField.name}\` field value \`${issueInStory.estimationMinutes}\`${ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX}`,
          );
          try {
            await this.issueRepository.clearProjectField(
              input.project,
              estimationMinutesField.fieldId,
              issueInStory,
            );
          } catch (error) {
            if (error instanceof StaleProjectItemError) {
              console.warn(
                `Skipping stale project item while clearing estimation minutes field: ${issueInStory.url} (itemId=${error.itemId})`,
              );
            } else {
              failures.push(error);
              failedIssueDescriptions.push(
                `${issueInStory.url}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
            continue;
          }
          await new Promise((resolve) => setTimeout(resolve, 5000));
        }
        if (
          completionDate50PercentConfidenceField &&
          !!issueInStory.completionDate50PercentConfidence &&
          (issueInStory.completionDate50PercentConfidence.getTime() <
            targetDate.getTime() + 7 * 24 * 60 * 60 * 1000 ||
            targetDate.getUTCDay() === 1)
        ) {
          await this.createCommentWithDedup(
            issueInStory,
            `\`${completionDate50PercentConfidenceField.name}\` field value \`${this.dateRepository.formatDateWithDayOfWeek(issueInStory.completionDate50PercentConfidence)}\`${ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX}`,
          );
          try {
            await this.issueRepository.clearProjectField(
              input.project,
              completionDate50PercentConfidenceField.fieldId,
              issueInStory,
            );
          } catch (error) {
            if (error instanceof StaleProjectItemError) {
              console.warn(
                `Skipping stale project item while clearing completion date field: ${issueInStory.url} (itemId=${error.itemId})`,
              );
            } else {
              failures.push(error);
              failedIssueDescriptions.push(
                `${issueInStory.url}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
            continue;
          }
          await new Promise((resolve) => setTimeout(resolve, 5000));
        }
        for (const assignee of issueInStory.assignees) {
          assignees.add(assignee);
        }
      }
      for (const assignee of assignees) {
        await this.issueRepository.createNewIssue(
          input.org,
          input.repo,
          `Put estimation fields of \`${story.name}\` for ${assignee} :pray:`,
          this.createEstimationIssueBody(
            { storyIssue, issues: storyObject.issues },
            input.urlOfStoryView,
            input.project,
          ),
          [assignee],
          ['story:workflow-management'],
        );
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
    if (failedIssueDescriptions.length > 0) {
      throw createErrorAggregate(
        failures,
        `Failed to create estimation issue for ${failedIssueDescriptions.length} issue(s): ${failedIssueDescriptions.join('; ')}`,
      );
    }
  };
  private createCommentWithDedup = async (
    issue: Issue,
    commentBody: string,
  ): Promise<void> => {
    await commentCreateWithDedupRetry(
      commentBody,
      async () => {
        const existing =
          await this.issueRepository.getIssueOrPullRequestComments(issue.url);
        return existing.map((c) => ({
          text: c.body,
          createdAt: c.createdAt,
        }));
      },
      async () => {
        await this.issueRepository.createComment(issue, commentBody);
      },
      () => new Date(),
      this.sleep,
    );
  };

  createEstimationIssueBody = (
    storyObject: {
      storyIssue: Issue;
      issues: Issue[];
    },
    urlObStoryView: string,
    project: Project,
  ): string => {
    return `This issue is experimental workflow :pray:
- Target story: ${storyObject.storyIssue.url}

## Tasks
- [ ] 1. Fill \`50% confidence completion date\` to all issues on ${urlObStoryView}?filterQuery=story%3A%22${encodeForURI(storyObject.storyIssue.story)}%22+is%3Aopen+no%3A%22${encodeForURI(project.completionDate50PercentConfidence?.name)}%22+assignee%3A%40me+-label%3Astory
- [ ] 2. Fill \`Remaining Estimation (minutes)\` to all issues on ${urlObStoryView}?filterQuery=story%3A%22${encodeForURI(storyObject.storyIssue.story)}%22+is%3Aopen+no%3A%22${encodeForURI(project.remainingEstimationMinutes?.name)}%22+assignee%3A%40me+-label%3Astory
- [ ] 3. Take screenshot and comment to this issue about ${urlObStoryView}?filterQuery=story%3A%22${encodeForURI(storyObject.storyIssue.story)}%22+is%3Aopen+assignee%3A%40me+-label%3Astory
- [ ] 4. Close

⚡⚡⚡
Dont forget, it's just 50% confidence :pray:
This is the date you think you have a 50-50 chance of completing the task. Think of it as "if everything goes normally (not best-case, not worst-case), when would this be done?"

Important: You will NOT be held accountable if you miss this date. We're using this for project planning, not for performance evaluation. We manage delays and risks at the project level with buffers.

Please give your honest estimate without adding any "just in case" padding. Focus only on the actual work time needed, assuming things go smoothly but not perfectly.

That's all! Let me know if you have any questions.
⚡⚡⚡
`;
  };
  createSummaryIssueBody = (
    summaryStoryIssue: Map<
      string,
      (Issue & {
        name: string;
        color: string;
        description: string;
      })[]
    >,
    urlOfStoryView: string,
  ): string => {
    return `

${Array.from(summaryStoryIssue.keys())
  .map((key) => {
    return `
## ${key}
${summaryStoryIssue
  .get(key)
  ?.map((issue) => {
    const storyColor = `:${issue.color === 'BLUE' ? 'large_' : ''}${issue.color === 'GRAY' ? 'black' : issue.color === 'PINK' ? 'red' : issue.color.toLowerCase()}_circle:`;
    const stakeHolder = issue.labels.find(
      (label) => label === 'story:stakeholder:user',
    )
      ? `:bust_in_silhouette:`
      : issue.labels.find((label) => label === 'story:stakeholder:engineer')
        ? `:gear:`
        : issue.labels.find((label) => label === 'story:stakeholder:cs-team')
          ? `:headphones:`
          : issue.labels.find(
                (label) => label === 'story:stakeholder:potential-user',
              )
            ? ':busts_in_silhouette:'
            : issue.labels.find(
                  (label) => label === 'story:stakeholder:sales-team',
                )
              ? ':briefcase:'
              : ':question:';
    const boardUrl = `${urlOfStoryView}?filterQuery=story%3A%22${encodeForURI(issue.story)}%22+is%3Aopen`;

    return `- ${storyColor} ${stakeHolder} ${issue.url} [:memo:](${boardUrl})`;
  })
  .join('\n')}`;
  })
  .join('\n')}`;
  };
}
