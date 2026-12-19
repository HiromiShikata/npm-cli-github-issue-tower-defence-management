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

export const buildStoryObjectMap = (input: {
  project: Project;
  issues: Issue[];
}): StoryObjectMap => {
  const storyObjectMap: StoryObjectMap = new Map();
  const stories = input.project.story?.stories ?? [];
  const allOptionNames = stories.map((story) => story.name);
  for (const story of stories) {
    const openIssues = input.issues.filter((issue) => !issue.isClosed);
    const exactStoryIssue = openIssues.find(
      (issue) =>
        issue.title === story.name && (issue.labels ?? []).includes('story'),
    );
    const storyIssue =
      exactStoryIssue ??
      openIssues.find(
        (issue) =>
          ((issue.labels ?? []).length === 0 ||
            (issue.labels ?? []).includes('story')) &&
          isStoryOptionOwnedByIssueTitle({
            optionName: story.name,
            issueTitle: issue.title,
            allOptionNames,
          }),
      );
    storyObjectMap.set(story.id, {
      story,
      storyIssue: storyIssue ?? null,
      issues: input.issues.filter((issue) => issue.storyOptionId === story.id),
    });
  }
  return storyObjectMap;
};
