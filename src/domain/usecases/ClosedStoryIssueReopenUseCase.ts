import { Issue } from '../entities/Issue';
import { IssueSummary } from '../entities/IssueSummary';
import {
  findStoryIssueForOption,
  StoryObjectMap,
} from '../entities/StoryObjectMap';
import { IssueRepository } from './adapter-interfaces/IssueRepository';

export class ClosedStoryIssueReopenUseCase {
  constructor(
    private readonly issueRepository: Pick<
      IssueRepository,
      'reopenIssueByUrl' | 'getIssueByUrl' | 'getIssueSummariesByLabelAndState'
    >,
  ) {}

  run = async (params: {
    issues: Issue[];
    storyObjectMap: StoryObjectMap;
    storyIssueOwnerRepo: string;
  }): Promise<number> => {
    let reopenedCount = 0;
    const errors: unknown[] = [];
    const [owner, repositoryName] = params.storyIssueOwnerRepo.split('/');
    const loadOpenStoryIssueSummaries = this.createStoryIssueSummariesLoader({
      owner,
      repositoryName,
      state: 'open',
    });
    const loadClosedStoryIssueSummaries = this.createStoryIssueSummariesLoader({
      owner,
      repositoryName,
      state: 'closed',
    });
    const allOptionNames = [...params.storyObjectMap.values()].map(
      (storyObject) => storyObject.story.name,
    );

    for (const storyObject of params.storyObjectMap.values()) {
      if (storyObject.storyIssue !== null) {
        continue;
      }
      if (storyObject.story.name.startsWith('regular / ')) {
        continue;
      }
      const openStoryIssue = findStoryIssueForOption({
        optionName: storyObject.story.name,
        allOptionNames,
        candidateIssues: await loadOpenStoryIssueSummaries(),
      });
      if (openStoryIssue) {
        continue;
      }
      const closedBoardStoryIssue = findStoryIssueForOption({
        optionName: storyObject.story.name,
        allOptionNames,
        candidateIssues: params.issues.filter(
          (issue) => issue.isClosed && issue.labels.includes('story'),
        ),
      });
      const closedStoryIssue =
        closedBoardStoryIssue ??
        (await this.findArchivedClosedStoryIssue(
          storyObject.story.name,
          loadClosedStoryIssueSummaries,
        ));
      if (!closedStoryIssue) {
        continue;
      }
      try {
        await this.issueRepository.reopenIssueByUrl(closedStoryIssue.url);
        storyObject.storyIssue = {
          ...closedStoryIssue,
          isClosed: false,
          stateReason: 'REOPENED',
          state: 'OPEN',
        };
        reopenedCount++;
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length > 0) {
      throw new AggregateError(
        errors,
        `Failed to reopen ${errors.length} story issue(s)`,
      );
    }
    return reopenedCount;
  };

  private readonly createStoryIssueSummariesLoader = (params: {
    owner: string;
    repositoryName: string;
    state: 'open' | 'closed';
  }): (() => Promise<IssueSummary[]>) => {
    let storyIssueSummaries: Promise<IssueSummary[]> | null = null;
    return () => {
      if (storyIssueSummaries === null) {
        storyIssueSummaries =
          this.issueRepository.getIssueSummariesByLabelAndState({
            ...params,
            label: 'story',
          });
      }
      return storyIssueSummaries;
    };
  };

  private readonly findArchivedClosedStoryIssue = async (
    storyName: string,
    loadClosedStoryIssueSummaries: () => Promise<IssueSummary[]>,
  ): Promise<Issue | null> => {
    const closedStoryIssueSummary = (
      await loadClosedStoryIssueSummaries()
    ).find((storyIssueSummary) => storyIssueSummary.title === storyName);
    if (!closedStoryIssueSummary) {
      return null;
    }
    const issue = await this.issueRepository.getIssueByUrl(
      closedStoryIssueSummary.url,
    );
    if (!issue || !issue.isClosed || !issue.labels.includes('story')) {
      return null;
    }
    return issue;
  };
}
