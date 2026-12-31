import { mock } from 'jest-mock-extended';
import { buildStoryIssueUrlByOptionName } from './ProjectIssuesCacheRepository';
import { Issue } from '../../domain/entities/Issue';
import { FieldOption } from '../../domain/entities/Project';

const option = (name: string) => mock<FieldOption>({ id: `id-${name}`, name });

const storyIssue = (overrides: {
  url: string;
  title: string;
  story: string | null;
  labels?: string[];
  isClosed?: boolean;
}) =>
  mock<Issue>({
    url: overrides.url,
    title: overrides.title,
    story: overrides.story,
    labels: overrides.labels ?? ['story'],
    isClosed: overrides.isClosed ?? false,
    state: overrides.isClosed ? 'CLOSED' : 'OPEN',
  });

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

  it('does not use the Story value when no issue has a title equal to the option name', () => {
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

    expect(map['feature / Beta']).toBeUndefined();
    expect(map['feature / Alpha']).toBeUndefined();
  });

  it.each([
    {
      name: 'chooses the exact title over a title that is only a prefix',
      issues: [
        storyIssue({
          url: 'https://github.com/test-org/test-repo/issues/11',
          title: 'feature / Alpha',
          story: null,
        }),
        storyIssue({
          url: 'https://github.com/test-org/test-repo/issues/12',
          title: 'feature / Al',
          story: null,
        }),
      ],
      expectedUrl: 'https://github.com/test-org/test-repo/issues/11',
    },
    {
      name: 'does not choose a closed issue',
      issues: [
        storyIssue({
          url: 'https://github.com/test-org/test-repo/issues/13',
          title: 'feature / Alpha',
          story: null,
          isClosed: true,
        }),
      ],
      expectedUrl: undefined,
    },
    {
      name: 'chooses a story-labelled prefix title when no exact title exists',
      issues: [
        storyIssue({
          url: 'https://github.com/test-org/test-repo/issues/15',
          title: 'feature / Alp',
          story: null,
        }),
      ],
      expectedUrl: 'https://github.com/test-org/test-repo/issues/15',
    },
    {
      name: 'does not choose an issue without the story label',
      issues: [
        storyIssue({
          url: 'https://github.com/test-org/test-repo/issues/14',
          title: 'feature / Alpha',
          story: null,
          labels: ['bug'],
        }),
      ],
      expectedUrl: undefined,
    },
  ])('$name', ({ issues, expectedUrl }) => {
    const map = buildStoryIssueUrlByOptionName(issues, [
      option('feature / Alpha'),
    ]);

    expect(map['feature / Alpha']).toBe(expectedUrl);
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
