import type { Issue } from '../../../domain/entities/Issue';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import {
  createConsolePressedOperationComparison,
  type ConsolePressedOperationComparisonSources,
} from './consolePressedOperationComparison';

const issueUrl = 'https://github.com/example/repository/issues/42';
const prUrl = 'https://github.com/example/repository/pull/43';
const storyIssueUrl = 'https://github.com/example/repository/issues/7';
const firstStoryIssueUrl = 'https://github.com/example/repository/issues/6';
const dependedUrl = 'https://github.com/example/repository/issues/9';
const acceptedAt = '2026-12-30T00:00:00.000Z';
const pjcode = 'example';

type State = {
  issue: {
    title: string;
    body: string;
    state: 'OPEN' | 'CLOSED';
    status: string;
    story: string;
    agentOptionId: string;
    nextActionDate: Date | null;
    nextActionHour: number | null;
    dependedIssueUrls: string[];
  };
  stories: FieldOption[];
  comment: string;
  commentIds: number[];
  maximum: number;
  offBoard: boolean;
};

const option = (
  id: string,
  name: string,
  color: FieldOption['color'],
): FieldOption => ({ id, name, color, description: `${name} description` });

const initialState = (): State => ({
  issue: {
    title: 'press title',
    body: 'press body',
    state: 'OPEN',
    status: 'Preparation',
    story: 'first',
    agentOptionId: 'agent-press',
    nextActionDate: new Date('2027-01-01T00:00:00.000Z'),
    nextActionHour: 9,
    dependedIssueUrls: [],
  },
  stories: [option('a', 'first', 'GRAY'), option('b', 'second', 'RED')],
  comment: 'press comment',
  commentIds: [1],
  maximum: 5,
  offBoard: false,
});

type Row = {
  name: string;
  requestPath: string;
  body: Record<string, unknown>;
  change?: (state: State) => void;
  desire?: (state: State) => void;
  recordedOn?: string;
};

const triage = (action: string, extra: Record<string, unknown> = {}) => ({
  requestPath: '/api/triage',
  body: { pjcode, issueUrl, projectItemId: 'item', action, ...extra },
});

const review = (action: string) => ({
  requestPath: '/api/review',
  body: { pjcode, issueUrl, prUrl, projectItemId: 'item', action },
});

const story = (requestPath: string, extra: Record<string, unknown>) => ({
  requestPath,
  body: { pjcode, ...extra },
});

const setStatus =
  (status: string) =>
  (state: State): void => {
    state.issue.status = status;
  };

const close = (state: State): void => {
  state.issue.state = 'CLOSED';
};

const rows: Row[] = [
  {
    name: 'issue title',
    requestPath: '/api/renameissue',
    body: { issueUrl, newTitle: 'new title', seenTitle: 'press title' },
    change: (state) => {
      state.issue.title = 'later title';
    },
    desire: (state) => {
      state.issue.title = 'new title';
    },
  },
  {
    name: 'issue body',
    requestPath: '/api/issuebody',
    body: { issueUrl, body: 'new body', seenBody: 'press body' },
    change: (state) => {
      state.issue.body = 'later body';
    },
    desire: (state) => {
      state.issue.body = 'new body';
    },
  },
  {
    name: 'comment body',
    requestPath: '/api/issuecommentbody',
    body: {
      issueUrl,
      commentId: 1,
      body: 'new comment',
      seenCommentBody: 'press comment',
    },
    change: (state) => {
      state.comment = 'later comment';
    },
    desire: (state) => {
      state.comment = 'new comment';
    },
  },
  {
    name: 'close',
    ...triage('close'),
    desire: close,
  },
  {
    name: 'status',
    ...triage('set_status', { statusName: 'Awaiting Workspace' }),
    change: setStatus('Done'),
    desire: setStatus('Awaiting Workspace'),
  },
  {
    name: 'story of the issue',
    ...triage('set_story', { storyOptionId: 'b' }),
    change: (state) => {
      state.issue.story = 'another';
    },
    desire: (state) => {
      state.issue.story = 'second';
    },
  },
  {
    name: 'agent',
    ...triage('set_agent', { agentOptionId: 'agent-new' }),
    change: (state) => {
      state.issue.agentOptionId = 'agent-later';
    },
    desire: (state) => {
      state.issue.agentOptionId = 'agent-new';
    },
  },
  {
    name: 'next action date',
    ...triage('set_next_action_date', { nextActionDate: '2027-02-02' }),
    change: (state) => {
      state.issue.nextActionDate = new Date('2027-03-03T00:00:00.000Z');
    },
    desire: (state) => {
      state.issue.nextActionDate = new Date('2027-02-02T00:00:00.000Z');
    },
  },
  {
    name: 'next action hour',
    ...triage('set_next_action_hour', { nextActionHour: 17 }),
    change: (state) => {
      state.issue.nextActionHour = 12;
    },
    desire: (state) => {
      state.issue.nextActionHour = 17;
    },
  },
  {
    name: 'snooze hours',
    ...triage('snooze_1hour'),
    change: (state) => {
      state.issue.nextActionHour = 12;
    },
  },
  {
    name: 'snooze days',
    ...triage('snooze_1day'),
    change: (state) => {
      state.issue.nextActionDate = new Date('2027-03-03T00:00:00.000Z');
    },
  },
  {
    name: 'review close',
    ...review('close'),
    change: setStatus('Done'),
    desire: (state) => {
      state.issue.status = 'Awaiting Workspace';
      state.issue.state = 'CLOSED';
    },
  },
  {
    name: 'review unnecessary',
    ...review('unnecessary'),
    change: setStatus('Done'),
    desire: (state) => {
      state.issue.status = 'Awaiting Workspace';
      state.issue.state = 'CLOSED';
    },
  },
  {
    name: 'review request changes',
    ...review('request_changes'),
    change: setStatus('Done'),
    desire: setStatus('Awaiting Workspace'),
  },
  {
    name: 'review approve and merge',
    ...review('approve_and_merge'),
    change: setStatus('Done'),
    desire: setStatus('Awaiting Workspace'),
  },
  {
    name: 'in tmux',
    requestPath: '/api/intmux',
    body: { pjcode, issueUrl, action: 'set_intmux' },
    change: setStatus('Done'),
    desire: setStatus('In Tmux by human'),
  },
  {
    name: 'depended issue',
    requestPath: '/api/setdependedissueurl',
    body: { pjcode, issueUrl, dependedIssueUrl: dependedUrl },
    change: (state) => {
      state.issue.dependedIssueUrls = [prUrl];
    },
    desire: (state) => {
      state.issue.dependedIssueUrls = [dependedUrl];
    },
  },
  {
    name: 'story order',
    ...story('/api/reorderstory', { storyOptionId: 'b', direction: 'up' }),
    change: (state) => {
      state.stories = [...state.stories, option('c', 'third', 'BLUE')];
    },
    desire: (state) => {
      state.stories = [state.stories[1], state.stories[0]];
    },
    recordedOn: storyIssueUrl,
  },
  {
    name: 'story order by color',
    ...story('/api/sortstoriesbycolor', {}),
    change: (state) => {
      state.stories = [
        ...state.stories,
        option('c', 'third', 'GRAY'),
      ].reverse();
    },
    desire: (state) => {
      state.stories = [state.stories[1], state.stories[0]];
    },
    recordedOn: firstStoryIssueUrl,
  },
  {
    name: 'story addition',
    ...story('/api/addstory', { storyName: 'added' }),
    desire: (state) => {
      state.stories = [...state.stories, option('c', 'added', 'RED')];
    },
  },
  {
    name: 'story deletion',
    ...story('/api/deletestory', { storyOptionId: 'b' }),
    change: (state) => {
      state.stories[1] = option('b', 'later', 'GRAY');
    },
    desire: (state) => {
      state.stories = [state.stories[0]];
    },
    recordedOn: storyIssueUrl,
  },
  {
    name: 'story name',
    ...story('/api/renamestory', { storyOptionId: 'b', newName: 'new name' }),
    change: (state) => {
      state.stories[1] = option('b', 'later', 'GRAY');
    },
    desire: (state) => {
      state.stories[1] = option('b', 'new name', 'GRAY');
    },
    recordedOn: storyIssueUrl,
  },
  {
    name: 'story color',
    ...story('/api/storycolor', { storyOptionId: 'b', newColor: 'BLUE' }),
    change: (state) => {
      state.stories[1] = option('b', 'second', 'PINK');
    },
    desire: (state) => {
      state.stories[1] = option('b', 'second', 'BLUE');
    },
    recordedOn: storyIssueUrl,
  },
  {
    name: 'story description',
    ...story('/api/storydescription', {
      storyOptionId: 'b',
      description: 'new description',
    }),
    change: (state) => {
      state.stories[1] = { ...state.stories[1], description: 'later' };
    },
    desire: (state) => {
      state.stories[1] = {
        ...state.stories[1],
        description: 'new description',
      };
    },
    recordedOn: storyIssueUrl,
  },
  {
    name: 'project settings',
    requestPath: '/api/projectsettings',
    body: {
      pjcode,
      maximumPreparingIssuesCount: 10,
      seenMaximumPreparingIssuesCount: 5,
    },
    change: (state) => {
      state.maximum = 7;
    },
    desire: (state) => {
      state.maximum = 10;
    },
    recordedOn: firstStoryIssueUrl,
  },
];

const noChange = (): void => undefined;

const harness = () => {
  const state = initialState();
  const records: { url: string; text: string }[] = [];
  const project = (): Project => ({
    id: 'project',
    url: 'https://github.com/users/example/projects/1',
    databaseId: 1,
    name: 'example',
    status: { name: 'Status', fieldId: 'status', statuses: [] },
    nextActionDate: null,
    nextActionHour: null,
    story: {
      name: 'Story',
      fieldId: 'story',
      databaseId: 1,
      stories: state.stories.map((entry) => ({ ...entry })),
      workflowManagementStory: { id: 'a', name: 'first' },
    },
    remainingEstimationMinutes: null,
    dependedIssueUrlSeparatedByComma: null,
    completionDate50PercentConfidence: null,
    agent: null,
  });
  const issue = (url: string, overrides: Partial<Issue> = {}): Issue => ({
    ...state.issue,
    dependedIssueUrls: [...state.issue.dependedIssueUrls],
    url,
    nameWithOwner: 'example/repository',
    number: 42,
    labels: [],
    assignees: [],
    estimationMinutes: null,
    completionDate50PercentConfidence: null,
    org: 'example',
    repo: 'repository',
    body: state.issue.body,
    itemId: 'item',
    isPr: false,
    isInProgress: false,
    isClosed: false,
    createdAt: new Date(acceptedAt),
    author: 'example',
    closingIssueReferenceUrls: [],
    agent: null,
    stateReason: null,
    plainCrossRepoIssueReferenceUrls: [],
    ...overrides,
  });
  const cachedProject = project();
  const sources: ConsolePressedOperationComparisonSources = {
    resolveIssueRepository: () => ({
      get: async (url) => (state.offBoard ? null : issue(url)),
      getIssueByUrl: async (url) => issue(url),
      getIssueOrPullRequestComments: async () =>
        state.commentIds.map((id) => ({
          id,
          author: 'example',
          body: state.comment,
          createdAt: new Date(acceptedAt),
        })),
      readCachedIssues: async () => ({
        lastFetchedAt: acceptedAt,
        issues: [
          issue(issueUrl),
          issue(prUrl),
          issue(firstStoryIssueUrl, { title: 'first', labels: ['story'] }),
          issue(storyIssueUrl, { title: 'second', labels: ['story'] }),
        ],
      }),
      createCommentByUrl: async (url, text) => {
        records.push({ url, text });
        return {
          id: 2,
          author: 'example',
          body: text,
          createdAt: new Date(acceptedAt),
        };
      },
    }),
    resolveProject: async () => ({ project: cachedProject }),
    readLiveProject: async () => project(),
    readMaxPreparingIssuesCount: async () => state.maximum,
    log: () => undefined,
  };
  return {
    state,
    records,
    comparison: createConsolePressedOperationComparison(sources),
  };
};

const replay = async (
  row: Pick<Row, 'requestPath' | 'body'>,
  afterPress: (state: State) => void,
  options: { withoutSeen?: true; completedMethod?: string } = {},
) => {
  const { state, records, comparison } = harness();
  const seen = await comparison.captureSeen(row.requestPath, row.body);
  afterPress(state);
  const send = await comparison.shouldSend({
    requestPath: row.requestPath,
    body: row.body,
    acceptedAt,
    completedWrites:
      options.completedMethod === undefined
        ? []
        : [
            {
              method: options.completedMethod,
              argsJson: '[]',
              result: null,
            },
          ],
    seen: options.withoutSeen ? {} : seen,
  });
  return { send, records };
};

describe('console pressed operation comparison', () => {
  it.each(rows)('$name: sends when nothing changed', async (row) => {
    expect(await replay(row, noChange)).toEqual({
      send: true,
      records: [],
    });
  });

  it.each(rows.filter((row) => row.change !== undefined))(
    '$name: records and does not send when changed meanwhile',
    async (row) => {
      const { send, records } = await replay(row, row.change ?? noChange);
      expect(send).toBe(false);
      expect(records).toHaveLength(1);
      expect(records[0].url).toBe(row.recordedOn ?? issueUrl);
      expect(records[0].text).toContain(row.requestPath);
      expect(records[0].text).toContain(acceptedAt);
    },
  );

  it.each(rows.filter((row) => row.desire !== undefined))(
    '$name: handles a value that already is the desired one',
    async (row) => {
      const result = await replay(row, row.desire ?? noChange);
      expect(result.send).toBe(false);
      expect(result.records).toHaveLength(1);
      expect(result.records[0].text).toContain('live value:');
      expect(result.records[0].text).toContain('intended request:');
      expect(result.records[0].text).toContain(acceptedAt);
    },
  );

  it.each(rows)('$name: sends when no seen value exists', async (row) => {
    const withoutSeenBody = Object.fromEntries(
      Object.entries(row.body).filter(([key]) => !key.startsWith('seen')),
    );
    expect(
      await replay(
        { requestPath: row.requestPath, body: withoutSeenBody },
        row.change ?? noChange,
        { withoutSeen: true },
      ),
    ).toEqual({ send: true, records: [] });
  });

  it.each([
    '/api/comment',
    '/api/reviewcomment',
    '/api/createissue',
    '/api/createworkflowissue',
  ])('%s: sends without comparing', async (requestPath) => {
    expect(
      await replay({ requestPath, body: { pjcode, issueUrl } }, close),
    ).toEqual({ send: true, records: [] });
  });

  it('does not compare a write the operation already completed', async () => {
    expect(
      await replay(
        triage('set_status', { statusName: 'Awaiting Workspace' }),
        setStatus('Done'),
        { completedMethod: 'updateStatus' },
      ),
    ).toEqual({ send: true, records: [] });
  });

  it('sends an already applied status that still carries a comment', async () => {
    const result = await replay(
      triage('set_status', {
        statusName: 'Awaiting Workspace',
        commentBody: 'note',
      }),
      setStatus('Awaiting Workspace'),
    );
    expect(result.send).toBe(false);
    expect(result.records).toHaveLength(1);
    expect(result.records[0].text).toContain('"Awaiting Workspace"');
    expect(result.records[0].text).toContain('intended request:');
  });

  it('sends a title when press-time, live, and intended values are equal', async () => {
    expect(
      await replay(
        {
          requestPath: '/api/renameissue',
          body: { issueUrl, newTitle: 'press title', seenTitle: 'press title' },
        },
        noChange,
      ),
    ).toEqual({ send: true, records: [] });
  });

  it('sends a status with a comment when press-time, live, and intended values are equal', async () => {
    expect(
      await replay(
        triage('set_status', {
          statusName: 'Preparation',
          expectedStatusName: 'Preparation',
          commentBody: 'note',
        }),
        noChange,
      ),
    ).toEqual({ send: true, records: [] });
  });

  it('records and does not send a rewrite of a comment that was deleted', async () => {
    const { send, records } = await replay(
      {
        requestPath: '/api/issuecommentbody',
        body: {
          issueUrl,
          commentId: 2,
          body: 'new comment',
          seenCommentBody: 'press comment',
        },
      },
      noChange,
    );
    expect(send).toBe(false);
    expect(records).toHaveLength(1);
    expect(records[0].text).toContain('live value: not found');
  });

  it('reads an issue that is not on the project board from the issue itself', async () => {
    expect(
      await replay(
        {
          requestPath: '/api/renameissue',
          body: { issueUrl, newTitle: 'new title', seenTitle: 'press title' },
        },
        (state) => {
          state.offBoard = true;
        },
      ),
    ).toEqual({ send: true, records: [] });
  });

  it('prefers the value the screen sent over the cached one', async () => {
    const { send, records } = await replay(
      {
        requestPath: '/api/renameissue',
        body: { issueUrl, newTitle: 'new title', seenTitle: 'screen title' },
      },
      () => undefined,
    );
    expect(send).toBe(false);
    expect(records[0].text).toContain('screen title');
  });

  it('deletes all comments once when the press-time comment ids are unchanged', async () => {
    const { state, comparison, records } = harness();
    const body = { issueUrl, seenCommentIds: [1, 2] };
    state.commentIds = [1, 2];
    const seen = await comparison.captureSeen('/api/deleteallcomments', body);

    await expect(
      comparison.shouldSend({
        requestPath: '/api/deleteallcomments',
        body,
        acceptedAt,
        completedWrites: [],
        seen,
      }),
    ).resolves.toBe(true);
    expect(state.commentIds).toEqual([1, 2]);
    expect(records).toHaveLength(0);
  });

  it.each([
    ['a comment was added after the press', [1, 2, 3]],
    ['all comments were deleted by someone else', []],
  ])(
    '%s: records the operation and deletes nothing',
    async (_name, liveCommentIds) => {
      const { state, comparison, records } = harness();
      const body = { issueUrl, seenCommentIds: [1, 2] };
      state.commentIds = [1, 2];
      const seen = await comparison.captureSeen('/api/deleteallcomments', body);
      state.commentIds = liveCommentIds;

      await expect(
        comparison.shouldSend({
          requestPath: '/api/deleteallcomments',
          body,
          acceptedAt,
          completedWrites: [],
          seen,
        }),
      ).resolves.toBe(false);
      expect(records).toHaveLength(1);
      expect(records[0].text).toContain('/api/deleteallcomments');
      expect(records[0].text).toContain(acceptedAt);
    },
  );

  it('deletes remaining comments after a rate-limited delete attempt', async () => {
    const { state, comparison, records } = harness();
    const body = { issueUrl, seenCommentIds: [1, 2, 3] };
    state.commentIds = [1, 2, 3];
    const seen = await comparison.captureSeen('/api/deleteallcomments', body);
    state.commentIds = [3];

    const operation = {
      requestPath: '/api/deleteallcomments',
      body,
      acceptedAt,
      completedWrites: [],
      seen,
      attemptedWrites: [
        {
          method: 'deleteAllCommentsByUrl',
          argsJson: JSON.stringify([issueUrl]),
          attemptedAt: acceptedAt,
        },
      ],
    };
    await expect(comparison.shouldSend(operation)).resolves.toBe(true);
    expect(records).toHaveLength(0);
  });
});
