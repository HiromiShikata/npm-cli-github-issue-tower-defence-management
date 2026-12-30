import { buildStoryIssueUrlByOptionName } from './ProjectIssuesCacheRepository';
import { Issue } from '../../domain/entities/Issue';
import { FieldOption } from '../../domain/entities/Project';

const option = (name: string): FieldOption =>
  ({
    id: `id-${name}`,
    name,
    color: 'BLUE',
    description: '',
  }) as unknown as FieldOption;

const storyIssue = (overrides: {
  url: string;
  title: string;
  story: string | null;
  labels?: string[];
}): Issue =>
  ({
    url: overrides.url,
    title: overrides.title,
    story: overrides.story,
    labels: overrides.labels ?? ['story'],
  }) as unknown as Issue;

describe('buildStoryIssueUrlByOptionName', () => {
  it('prefers the issue whose title equals the option name over an issue whose Story value names that option', () => {
    const issues = [
      storyIssue({
        url: 'https://github.com/test-org/test-repo/issues/100',
        title: 'feature / Alpha',
        story: null,
      }),
      storyIssue({
        url: 'https://github.com/test-org/test-repo/issues/200',
        title: 'Beta task list',
        story: 'feature / Alpha',
      }),
    ];

    const map = buildStoryIssueUrlByOptionName(issues, [
      option('feature / Alpha'),
      option('feature / Beta'),
    ]);

    expect(map['feature / Alpha']).toBe(
      'https://github.com/test-org/test-repo/issues/100',
    );
  });

  it('uses the Story value when no issue has a title equal to the option name', () => {
    const issues = [
      storyIssue({
        url: 'https://github.com/test-org/test-repo/issues/5',
        title: 'unrelated title',
        story: 'feature / Beta',
      }),
    ];

    const map = buildStoryIssueUrlByOptionName(issues, [
      option('feature / Alpha'),
      option('feature / Beta'),
    ]);

    expect(map['feature / Beta']).toBe(
      'https://github.com/test-org/test-repo/issues/5',
    );
    expect(map['feature / Alpha']).toBeUndefined();
  });

  it('maps a title-matched issue to its own option even when its Story value points elsewhere', () => {
    const issues = [
      storyIssue({
        url: 'https://github.com/test-org/test-repo/issues/300',
        title: 'Monthly close 202610',
        story: 'feature / Beta',
      }),
    ];

    const map = buildStoryIssueUrlByOptionName(issues, [
      option('Monthly close 202610'),
      option('feature / Beta'),
    ]);

    expect(map['Monthly close 202610']).toBe(
      'https://github.com/test-org/test-repo/issues/300',
    );
  });

  it('ignores issues without the story label', () => {
    const issues = [
      storyIssue({
        url: 'https://github.com/test-org/test-repo/issues/400',
        title: 'feature / Alpha',
        story: null,
        labels: ['bug'],
      }),
    ];

    const map = buildStoryIssueUrlByOptionName(issues, [
      option('feature / Alpha'),
    ]);

    expect(map).toEqual({});
  });
});
