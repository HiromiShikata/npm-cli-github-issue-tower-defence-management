import { Issue } from './Issue';
import { Project, StoryOption } from './Project';

export type StoryObject = {
  story: StoryOption;
  storyIssue: Issue | null;
  issues: Issue[];
};
export type StoryObjectMap = Map<
  NonNullable<Project['story']>['stories'][0]['id'],
  StoryObject
>;

export const isStoryOptionOwnedByIssueTitle = (input: {
  optionName: string;
  issueTitle: string;
  allOptionNames: readonly string[];
}): boolean =>
  input.optionName.startsWith(input.issueTitle) &&
  !input.allOptionNames.some(
    (name) =>
      name.startsWith(input.issueTitle) &&
      name.length < input.optionName.length,
  );

export const findStoryIssueForOption = <
  IssueLike extends { title: string },
>(input: {
  optionName: string;
  allOptionNames: readonly string[];
  candidateIssues: readonly IssueLike[];
}): IssueLike | undefined =>
  input.candidateIssues.find((issue) => issue.title === input.optionName) ??
  input.candidateIssues.find((issue) => {
    const ownerOptionNames = input.allOptionNames.filter((optionName) =>
      isStoryOptionOwnedByIssueTitle({
        optionName,
        issueTitle: issue.title,
        allOptionNames: input.allOptionNames,
      }),
    );
    return (
      ownerOptionNames.length === 1 && ownerOptionNames[0] === input.optionName
    );
  });

export const buildStoryObjectMap = (input: {
  project: Project;
  issues: Issue[];
}): StoryObjectMap => {
  const storyObjectMap: StoryObjectMap = new Map();
  const stories = input.project.story?.stories ?? [];
  const allOptionNames = stories.map((story) => story.name);
  const openStoryIssues = input.issues.filter(
    (issue) => !issue.isClosed && (issue.labels ?? []).includes('story'),
  );
  for (const story of stories) {
    const storyIssue = findStoryIssueForOption({
      optionName: story.name,
      allOptionNames,
      candidateIssues: openStoryIssues,
    });
    storyObjectMap.set(story.id, {
      story,
      storyIssue: storyIssue ?? null,
      issues: input.issues.filter((issue) => issue.storyOptionId === story.id),
    });
  }
  return storyObjectMap;
};
