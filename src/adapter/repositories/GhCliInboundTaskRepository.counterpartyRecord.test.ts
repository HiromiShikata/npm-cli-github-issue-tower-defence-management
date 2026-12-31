import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import { inboundCounterpartyKeyRulesTestFixture } from '../../domain/services/inboundMessage/inboundCounterpartyKeyRules.testFixture';
import { GhCliInboundTaskRepository } from './GhCliInboundTaskRepository';
import { withBatchedGraphqlFallback } from './batchedGraphqlTestRunner';

const ownDomains = ['own-mailbox.example'];
const projectScope = {
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example/projects/1',
};
const taskUrl = (issueNumber: number) =>
  `https://github.com/example/tasks/issues/${issueNumber}`;

type Fixture = {
  issueNumber: number;
  state: 'open' | 'closed';
  createdAt: string;
  body: string;
  comments: { body: string; createdAt: string }[];
};

const runnerFor = (fixtures: Fixture[], queries: string[]) =>
  jest.fn(async (_program: string, args: string[]) => {
    const query = args.find((argument) => argument.startsWith('q='));
    if (query !== undefined) queries.push(query.slice(2));
    if (args.includes('search/issues')) {
      return {
        stdout: JSON.stringify({
          total_count: fixtures.length,
          items: fixtures.map((fixture) => ({
            html_url: taskUrl(fixture.issueNumber),
            title: `Task ${fixture.issueNumber}`,
            state: fixture.state,
            body: fixture.body,
            created_at: fixture.createdAt,
          })),
        }),
        stderr: '',
        exitCode: 0,
      };
    }
    if (args.includes('graphql')) {
      return {
        stdout: JSON.stringify({
          data: { repository: { issue: { userContentEdits: null } } },
        }),
        stderr: '',
        exitCode: 0,
      };
    }
    const commentsPath = args.find((argument) =>
      argument.endsWith('/comments'),
    );
    if (commentsPath !== undefined) {
      const issueNumber = Number(commentsPath.split('/')[4]);
      const fixture = fixtures.find((item) => item.issueNumber === issueNumber);
      return {
        stdout: JSON.stringify(
          fixture?.comments.map((comment) => ({
            body: comment.body,
            created_at: comment.createdAt,
          })) ?? [],
        ),
        stderr: '',
        exitCode: 0,
      };
    }
    return { stdout: '[]', stderr: '', exitCode: 0 };
  });

const repositoryFor = (fixtures: Fixture[], queries: string[]) =>
  new GhCliInboundTaskRepository(
    {
      runCommand: withBatchedGraphqlFallback({
        runCommand: runnerFor(fixtures, queries),
        spawnInteractive: () => undefined,
      }).runCommand,
      spawnInteractive: () => undefined,
    } satisfies LocalCommandRunner,
    'hs-test-login',
  );

describe('GhCliInboundTaskRepository counterparty records', () => {
  it('searches by the organization label and returns a suffix-variant send under the requested domain', async () => {
    const queries: string[] = [];
    const tasks = await repositoryFor(
      [
        {
          issueNumber: 301,
          state: 'open',
          createdAt: '2026-12-23T00:00:00Z',
          body: 'Inquiry sent.',
          comments: [
            {
              body: 'Scheduled at (UTC): 2026-12-24T07:00:00Z to person@sample-lights.co.jp',
              createdAt: '2026-12-24T07:01:00Z',
            },
          ],
        },
      ],
      queries,
    ).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [{ kind: 'emailDomain', value: 'sample-lights.example' }],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(queries.join(' ')).toContain('sample-lights');
    expect(queries[0]).toMatch(/^project:example\/1 /);
    expect(tasks[0]?.recordedCounterpartyKeys).toEqual([
      {
        key: { kind: 'emailDomain', value: 'sample-lights.example' },
        recordedAtIso: '2026-12-24T07:00:00Z',
      },
    ]);
    expect(tasks[0]?.recordedCounterpartyKeys?.[0]?.recipientAddress).not.toBe(
      'person@sample-lights.example',
    );
  });

  it.each([
    {
      name: 'accepts a URL on a UTC timestamped form line',
      line: '| 株式会社サンプル | https://www.sample-housing.example/ | フォーム | 2026-12-22T02:14:29Z | 返信待ち |',
      expected: [taskUrl(301)],
    },
    {
      name: 'accepts a URL on a form line with a time of day in UTC when the comment has a full UTC time',
      line: 'Sent on 2026-12-22T02:30:00Z\n| 株式会社サンプル | 02:14:29Z | https://www.sample-housing.example/ | フォーム |',
      expected: [taskUrl(301)],
    },
    {
      name: 'rejects a URL without a UTC time',
      line: 'Sent on 2026-12-22T02:30:00Z\nhttps://www.sample-housing.example/ フォーム',
      expected: [],
    },
    {
      name: 'rejects a URL without フォーム',
      line: '2026-12-22T02:14:29Z https://www.sample-housing.example/',
      expected: [],
    },
  ])('$name', async ({ line, expected }) => {
    const queries: string[] = [];
    const tasks = await repositoryFor(
      [
        {
          issueNumber: 301,
          state: 'open',
          createdAt: '2026-12-23T00:00:00Z',
          body: 'Inquiry sent.',
          comments: [{ body: line, createdAt: '2026-12-24T07:01:00Z' }],
        },
      ],
      queries,
    ).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [{ kind: 'emailDomain', value: 'sample-housing.example' }],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(tasks.map((task) => task.issueUrl)).toEqual(expected);
  });

  it.each(['own-mailbox.example', 'gmail.com', 'github.com', 'mail.example'])(
    'does not search a label for %s',
    async (domain) => {
      const queries: string[] = [];
      await repositoryFor([], queries).searchOpenTasksRecordingCounterpartyKeys(
        projectScope,
        [{ kind: 'emailDomain', value: domain }],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      );

      expect(queries.join(' ')).not.toContain(`"${domain.split('.')[0]}"`);
    },
  );

  it('returns only open tasks and records every mention of each key with its piece timestamp', async () => {
    const queries: string[] = [];
    const result = await repositoryFor(
      [
        {
          issueNumber: 1,
          state: 'open',
          createdAt: '2026-12-23T00:00:00Z',
          body: 'Inquiry for the new task.',
          comments: [
            {
              body: 'ドメイン: company.example Scheduled at (UTC): 2026-12-24T07:00:00Z',
              createdAt: '2026-12-24T07:00:00Z',
            },
            {
              body: '交渉 12345 Scheduled at (UTC): 2026-12-24T07:30:00Z',
              createdAt: '2026-12-24T07:30:00Z',
            },
            {
              body: [
                'Sender: counterparty@company.example',
                'Sent at (UTC): 2026-12-24T07:45:00Z',
                'Channel: gmail',
                'Conversation id: thread0000000001',
                'Subject: Reply',
                '',
                'Reply body',
              ].join('\n'),
              createdAt: '2026-12-24T07:50:00Z',
            },
          ],
        },
        {
          issueNumber: 2,
          state: 'closed',
          createdAt: '2026-12-23T00:00:00Z',
          body: '090-1234-5678',
          comments: [],
        },
        {
          issueNumber: 3,
          state: 'open',
          createdAt: '2026-12-23T00:00:00Z',
          body: 'company.example',
          comments: [
            {
              body: 'ドメイン: company.example (mentioned without a send time)',
              createdAt: '2026-12-24T08:00:00Z',
            },
          ],
        },
      ],
      queries,
    ).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [
        { kind: 'emailDomain', value: 'company.example' },
        { kind: 'platformDealNumber', value: '12345' },
      ],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(result).toEqual([
      {
        issueUrl: taskUrl(1),
        title: 'Task 1',
        body: 'Inquiry for the new task.',
        recordedCounterpartyKeys: [
          {
            key: { kind: 'emailDomain', value: 'company.example' },
            recordedAtIso: '2026-12-24T07:00:00Z',
          },
          {
            key: { kind: 'platformDealNumber', value: '12345' },
            recordedAtIso: '2026-12-24T07:30:00Z',
          },
        ],
        replies: [
          {
            key: { kind: 'emailDomain', value: 'company.example' },
            repliedAtIso: '2026-12-24T07:45:00Z',
          },
        ],
      },
    ]);
  });

  it('routes a reply by the recipient address and UTC send time of a send record without a Gmail id', async () => {
    const queries: string[] = [];
    const tasks = await repositoryFor(
      [
        {
          issueNumber: 81,
          state: 'open',
          createdAt: '2026-12-23T00:00:00Z',
          body: 'Inquiry sent.',
          comments: [
            {
              body: 'Scheduled at (UTC): 2026-12-24T07:00:00Z to counterparty@company.example.',
              createdAt: '2026-12-24T07:01:00Z',
            },
          ],
        },
      ],
      queries,
    ).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [{ kind: 'emailDomain', value: 'company.example' }],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(tasks.map((task) => task.issueUrl)).toEqual([taskUrl(81)]);
    expect(tasks[0]?.recordedCounterpartyKeys).toEqual([
      {
        key: { kind: 'emailDomain', value: 'company.example' },
        recordedAtIso: '2026-12-24T07:00:00Z',
      },
    ]);
  });

  it('uses the labelled recipient instead of the sender mailbox and keeps the reply on that task', async () => {
    const queries: string[] = [];
    const tasks = await repositoryFor(
      [
        {
          issueNumber: 88,
          state: 'open',
          createdAt: '2026-12-23T00:00:00Z',
          body: 'Inquiry sent.',
          comments: [
            {
              body: [
                'From: ours@own-mailbox.example',
                'Recipient: person1@client.example',
                'Scheduled at (UTC): 2026-12-24T07:00:00Z',
                'Channel: gmail',
                'Subject: Inquiry',
                '',
                'Inquiry body',
              ].join('\n'),
              createdAt: '2026-12-24T07:01:00Z',
            },
            {
              body: [
                'Sender: person1@client.example',
                'Sent at (UTC): 2026-12-24T08:00:00Z',
                'Channel: gmail',
                'Conversation id: thread0000000002',
                'Subject: Re: Inquiry',
                '',
                'Reply body',
              ].join('\n'),
              createdAt: '2026-12-24T08:01:00Z',
            },
          ],
        },
      ],
      queries,
    ).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [{ kind: 'emailDomain', value: 'client.example' }],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(tasks[0]?.recordedCounterpartyKeys?.[0]).toMatchObject({
      recipientAddress: 'person1@client.example',
    });
    expect(tasks[0]?.replies).toEqual([
      {
        key: { kind: 'emailDomain', value: 'client.example' },
        repliedAtIso: '2026-12-24T08:00:00Z',
      },
    ]);
  });

  it.each([
    {
      name: 'matches the exact role recipient address',
      comments: [
        {
          body: '2026-12-24T07:00:00Z 宛先: info@manufacturer.example に送信',
          createdAt: '2026-12-24T07:01:00Z',
        },
        {
          body: [
            'Sender: info@manufacturer.example',
            'Sent at (UTC): 2026-12-24T08:00:00Z',
            'Channel: gmail',
            'Conversation id: thread0000000003',
            'Subject: Re: Inquiry',
            '',
            'Reply body',
          ].join('\n'),
          createdAt: '2026-12-24T08:01:00Z',
        },
      ],
      expectedIssueNumbers: [91],
      expectedRecipientAddress: 'info@manufacturer.example',
      expectedReplies: [
        {
          key: {
            kind: 'emailAddress' as const,
            value: 'info@manufacturer.example',
          },
          repliedAtIso: '2026-12-24T08:00:00Z',
        },
      ],
    },
    {
      name: 'does not match another address of the same domain',
      comments: [
        {
          body: '2026-12-24T07:00:00Z 宛先: contact@manufacturer.example に送信',
          createdAt: '2026-12-24T07:01:00Z',
        },
      ],
      expectedIssueNumbers: [],
      expectedRecipientAddress: undefined,
      expectedReplies: [],
    },
    {
      name: 'does not match an address on a received-notice line',
      comments: [
        {
          body: '2026-12-24T07:00:00Z 受信: info@manufacturer.example からの依頼',
          createdAt: '2026-12-24T07:01:00Z',
        },
      ],
      expectedIssueNumbers: [],
      expectedRecipientAddress: undefined,
      expectedReplies: [],
    },
  ])(
    '$name',
    async ({
      comments,
      expectedIssueNumbers,
      expectedRecipientAddress,
      expectedReplies,
    }) => {
      const queries: string[] = [];
      const tasks = await repositoryFor(
        [
          {
            issueNumber: 91,
            state: 'open',
            createdAt: '2026-12-23T00:00:00Z',
            body: 'Inquiry sent.',
            comments,
          },
        ],
        queries,
      ).searchOpenTasksRecordingCounterpartyKeys(
        projectScope,
        [{ kind: 'emailAddress', value: 'info@manufacturer.example' }],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      );

      expect(tasks.map((task) => task.issueUrl)).toEqual(
        expectedIssueNumbers.map(taskUrl),
      );
      if (expectedRecipientAddress !== undefined)
        expect(tasks[0]?.recordedCounterpartyKeys?.[0]?.recipientAddress).toBe(
          expectedRecipientAddress,
        );
      expect(tasks[0]?.replies ?? []).toEqual(expectedReplies);
    },
  );

  it('records the labelled recipient address from a send line with received-mail wording', async () => {
    const queries: string[] = [];
    const tasks = await repositoryFor(
      [
        {
          issueNumber: 89,
          state: 'open',
          createdAt: '2026-12-01T09:00:00Z',
          body: 'Inquiry sent.',
          comments: [
            {
              body: '2026-12-01T10:00:00Z 宛先は taro@client-a.example、CC は ours@own-mailbox.example です。件名は「Re: 見積もり」で送りました。',
              createdAt: '2026-12-01T10:01:00Z',
            },
          ],
        },
      ],
      queries,
    ).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [{ kind: 'emailDomain', value: 'client-a.example' }],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.recordedCounterpartyKeys?.[0]).toMatchObject({
      recipientAddress: 'taro@client-a.example',
    });
  });

  it('keeps each destination address with its own domain', async () => {
    const queries: string[] = [];
    const tasks = await repositoryFor(
      [
        {
          issueNumber: 90,
          state: 'open',
          createdAt: '2026-12-01T09:00:00Z',
          body: 'Inquiry sent.',
          comments: [
            {
              body: [
                '2026-12-01T10:00:00Z 宛先: taro@client-a.example、backup@client-b.example、送信先: jiro@client-b.example',
                '件名は「見積もり」で送りました。',
              ].join(' '),
              createdAt: '2026-12-01T10:01:00Z',
            },
          ],
        },
      ],
      queries,
    ).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [
        { kind: 'emailDomain', value: 'client-a.example' },
        { kind: 'emailDomain', value: 'client-b.example' },
      ],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(
      tasks[0]?.recordedCounterpartyKeys?.map((record) => ({
        key: record.key,
        recipientAddress: record.recipientAddress,
      })),
    ).toEqual([
      {
        key: { kind: 'emailDomain', value: 'client-a.example' },
        recipientAddress: 'taro@client-a.example',
      },
      {
        key: { kind: 'emailDomain', value: 'client-b.example' },
        recipientAddress: 'jiro@client-b.example',
      },
    ]);
  });

  it('uses the send-record comment creation time when it is posted at 13:20Z after the 13:10Z receipt', async () => {
    const queries: string[] = [];
    const tasks = await repositoryFor(
      [
        {
          issueNumber: 87,
          state: 'open',
          createdAt: '2026-12-23T00:00:00Z',
          body: 'Inquiry sent.',
          comments: [
            {
              body: 'Scheduled at (UTC): 2026-12-24T13:00:00Z to person1@client.example',
              createdAt: '2026-12-24T13:20:00Z',
            },
          ],
        },
      ],
      queries,
    ).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [{ kind: 'emailDomain', value: 'client.example' }],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(tasks[0]?.recordedCounterpartyKeys).toEqual([
      {
        key: { kind: 'emailDomain', value: 'client.example' },
        recordedAtIso: '2026-12-24T13:00:00Z',
      },
    ]);
    expect(tasks[0]?.recordedCounterpartyKeys?.[0]).toMatchObject({
      commentCreatedAtIso: '2026-12-24T13:20:00Z',
      sentAtIso: '2026-12-24T13:00:00Z',
    });
  });

  it('uses the latest UTC time not after comment creation and falls back to creation time', async () => {
    const queries: string[] = [];
    const tasks = await repositoryFor(
      [
        {
          issueNumber: 89,
          state: 'open',
          createdAt: '2026-12-23T00:00:00Z',
          body: 'Inquiry sent.',
          comments: [
            {
              body: 'Scheduled at 2026-12-24T12:00:00Z; sent at 2026-12-24T10:00:00Z to person@company.example',
              createdAt: '2026-12-24T11:00:00Z',
            },
            {
              body: 'Reminder at 2026-12-24T15:00:00Z to person@company.example',
              createdAt: '2026-12-24T14:00:00Z',
            },
          ],
        },
        {
          issueNumber: 90,
          state: 'open',
          createdAt: '2026-12-23T00:00:00Z',
          body: 'Inquiry sent.',
          comments: [
            {
              body: 'Planned for 2026-12-24T15:00:00Z to person@company.example',
              createdAt: '2026-12-24T14:00:00Z',
            },
          ],
        },
      ],
      queries,
    ).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [{ kind: 'emailDomain', value: 'company.example' }],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(tasks.map((task) => task.recordedCounterpartyKeys)).toEqual([
      [
        expect.objectContaining({
          recordedAtIso: '2026-12-24T10:00:00Z',
          sentAtIso: '2026-12-24T10:00:00Z',
        }),
        expect.objectContaining({
          recordedAtIso: '2026-12-24T14:00:00Z',
          sentAtIso: '2026-12-24T14:00:00Z',
        }),
      ],
      [
        expect.objectContaining({
          recordedAtIso: '2026-12-24T14:00:00Z',
          sentAtIso: '2026-12-24T14:00:00Z',
        }),
      ],
    ]);
  });

  it('does not use an address on a 送信元 line as the recipient', async () => {
    const queries: string[] = [];
    const tasks = await repositoryFor(
      [
        {
          issueNumber: 91,
          state: 'open',
          createdAt: '2026-12-23T00:00:00Z',
          body: 'Inquiry sent.',
          comments: [
            {
              body: [
                '送信元: ours@own-mailbox.example',
                'ドメイン: company.example',
                'Sent at 2026-12-24T10:00:00Z',
              ].join('\n'),
              createdAt: '2026-12-24T10:01:00Z',
            },
          ],
        },
      ],
      queries,
    ).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [{ kind: 'emailDomain', value: 'company.example' }],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(tasks[0]?.recordedCounterpartyKeys?.[0]).not.toHaveProperty(
      'recipientAddress',
    );
  });

  it('skips received-notice lines for recipient fallback but keeps a plain send line', async () => {
    const cases = [
      {
        name: 'quoted From line',
        line: '> From: person@client-a.example',
        expected: undefined,
      },
      {
        name: 'Received from line',
        line: 'Received from person@client-a.example',
        expected: undefined,
      },
      {
        name: 'plain send line',
        line: 'Scheduled at (UTC): 2026-12-24T10:00:00Z to person@client-a.example',
        expected: 'person@client-a.example',
      },
    ];
    for (const [index, testCase] of cases.entries()) {
      const queries: string[] = [];
      const tasks = await repositoryFor(
        [
          {
            issueNumber: 92 + index,
            state: 'open',
            createdAt: '2026-12-23T00:00:00Z',
            body: 'Inquiry sent.',
            comments: [
              {
                body: [
                  'Scheduled at (UTC): 2026-12-24T10:00:00Z',
                  testCase.line,
                ].join('\n'),
                createdAt: '2026-12-24T10:01:00Z',
              },
            ],
          },
        ],
        queries,
      ).searchOpenTasksRecordingCounterpartyKeys(
        projectScope,
        [{ kind: 'emailDomain', value: 'client-a.example' }],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      );

      if (testCase.expected === undefined) expect(tasks).toEqual([]);
      else
        expect(tasks[0]?.recordedCounterpartyKeys?.[0]).toMatchObject({
          recipientAddress: testCase.expected,
        });
    }
  });

  it('does not take a counterparty key from a link inside a send record', async () => {
    const queries: string[] = [];
    const tasks = await repositoryFor(
      [
        {
          issueNumber: 82,
          state: 'open',
          createdAt: '2026-12-23T00:00:00Z',
          body: 'Inquiry sent.',
          comments: [
            {
              body: 'Scheduled at (UTC): 2026-12-24T07:00:00Z to counterparty@other.example. See https://company.example/contact for the form.',
              createdAt: '2026-12-24T07:01:00Z',
            },
          ],
        },
      ],
      queries,
    ).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [{ kind: 'emailDomain', value: 'company.example' }],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(tasks).toEqual([]);
  });

  it('dates a send record by the UTC time in the same text as the key, whatever its label', async () => {
    const queries: string[] = [];
    const tasks = await repositoryFor(
      [
        {
          issueNumber: 85,
          state: 'open',
          createdAt: '2026-12-23T00:00:00Z',
          body: 'Checked earlier.',
          comments: [
            {
              body: 'checked info@company.example at 2026-12-20T10:00:00Z',
              createdAt: '2026-12-24T07:01:00Z',
            },
            {
              body: 'Scheduled at (UTC): 2026-12-24T07:00:00Z to info@company.example',
              createdAt: '2026-12-24T07:30:00Z',
            },
          ],
        },
      ],
      queries,
    ).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [{ kind: 'emailDomain', value: 'company.example' }],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(
      tasks[0]?.recordedCounterpartyKeys?.map((record) => record.recordedAtIso),
    ).toEqual(['2026-12-20T10:00:00Z', '2026-12-24T07:00:00Z']);
  });

  it('does not take a send record from the task body, only from its comments', async () => {
    const queries: string[] = [];
    const tasks = await repositoryFor(
      [
        {
          issueNumber: 86,
          state: 'open',
          createdAt: '2026-12-23T00:00:00Z',
          body: 'Scheduled at (UTC): 2026-12-23T00:00:00Z info@company.example',
          comments: [],
        },
      ],
      queries,
    ).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [{ kind: 'emailDomain', value: 'company.example' }],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(tasks).toEqual([]);
  });

  it('keeps a company name written directly after a link in a send record', async () => {
    const queries: string[] = [];
    const tasks = await repositoryFor(
      [
        {
          issueNumber: 84,
          state: 'open',
          createdAt: '2026-12-23T00:00:00Z',
          body: 'Inquiry sent.',
          comments: [
            {
              body: 'Scheduled at (UTC): 2026-12-24T07:00:00Z. Form at https://example-form.example/contact株式会社サンプル商事',
              createdAt: '2026-12-24T07:01:00Z',
            },
          ],
        },
      ],
      queries,
    ).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [{ kind: 'companyName', value: 'サンプル商事' }],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(tasks.map((task) => task.issueUrl)).toEqual([taskUrl(84)]);
  });

  it('takes the site domain of a form send from its Channel URL', async () => {
    const queries: string[] = [];
    const tasks = await repositoryFor(
      [
        {
          issueNumber: 83,
          state: 'open',
          createdAt: '2026-12-23T00:00:00Z',
          body: 'Inquiry sent.',
          comments: [
            {
              body: 'Form send. Channel: https://www.company.example/contact/ Scheduled at (UTC): 2026-12-24T07:00:00Z',
              createdAt: '2026-12-24T07:01:00Z',
            },
          ],
        },
      ],
      queries,
    ).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [{ kind: 'emailDomain', value: 'company.example' }],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(tasks.map((task) => task.issueUrl)).toEqual([taskUrl(83)]);
  });

  it('does not record received-notice comments as counterparty records', async () => {
    const cases = [
      {
        name: 'From email notice',
        key: { kind: 'emailDomain' as const, value: 'client-a.example' },
        comment:
          '2026-12-01T10:00:00Z From: Taro <taro@client-a.example> のメールを確認した',
        expectedIssueNumbers: [],
      },
      {
        name: 'received email notice',
        key: { kind: 'emailDomain' as const, value: 'client-a.example' },
        comment:
          '2026-12-01T10:00:00Z 受信: taro@client-a.example からの見積もり依頼',
        expectedIssueNumbers: [],
      },
      {
        name: 'quoted email notice',
        key: { kind: 'emailDomain' as const, value: 'client-a.example' },
        comment: '2026-12-01T10:00:00Z > taro@client-a.example',
        expectedIssueNumbers: [],
      },
      {
        name: 'evaluated email notice',
        key: { kind: 'emailDomain' as const, value: 'client-a.example' },
        comment:
          '2026-12-01T10:00:00Z taro@client-a.example からのメールを評価した',
        expectedIssueNumbers: [],
      },
      {
        name: 'English received email notice',
        key: { kind: 'emailDomain' as const, value: 'client-a.example' },
        comment: '2026-12-01T10:00:00Z Received from taro@client-a.example',
        expectedIssueNumbers: [],
      },
      {
        name: 'voicemail notice',
        key: { kind: 'callerPhoneNumber' as const, value: '0312345678' },
        comment: '2026-12-01T10:00:00Z 留守電 03-1234-5678 を確認',
        expectedIssueNumbers: [],
      },
      {
        name: 'email send record',
        key: { kind: 'emailDomain' as const, value: 'client-a.example' },
        comment:
          '2026-12-01T10:00:00Z 宛先: taro@client-a.example に見積もりを送信',
        expectedIssueNumbers: [99],
      },
    ];

    const actualIssueNumbersByCase: { name: string; issueNumbers: number[] }[] =
      [];
    for (const testCase of cases) {
      const queries: string[] = [];
      const tasks = await repositoryFor(
        [
          {
            issueNumber: 99,
            state: 'open',
            createdAt: '2026-12-01T09:00:00Z',
            body: 'Inquiry sent.',
            comments: [
              {
                body: testCase.comment,
                createdAt: '2026-12-01T10:01:00Z',
              },
            ],
          },
        ],
        queries,
      ).searchOpenTasksRecordingCounterpartyKeys(
        projectScope,
        [testCase.key],
        ownDomains,
        inboundCounterpartyKeyRulesTestFixture,
      );

      actualIssueNumbersByCase.push({
        name: testCase.name,
        issueNumbers: tasks.map(() => 99),
      });
    }
    expect(actualIssueNumbersByCase).toEqual(
      cases.map(({ name, expectedIssueNumbers }) => ({
        name,
        issueNumbers: expectedIssueNumbers,
      })),
    );
  });

  it('splits counterparty terms across queries within the GitHub search limits', async () => {
    const queries: string[] = [];
    const keys = Array.from({ length: 8 }, (_, index) => ({
      kind: 'emailDomain' as const,
      value: `company-${index}-${'x'.repeat(30)}.example`,
    }));
    await repositoryFor([], queries).searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      keys,
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(queries.length).toBeGreaterThan(1);
    for (const query of queries) {
      expect(query.split(' OR ').length - 1).toBeLessThanOrEqual(5);
      expect(query.length).toBeLessThanOrEqual(256);
    }
    const searchedTerms = queries.flatMap((query) =>
      [...query.matchAll(/"([^"]+)"/g)].map((match) => match[1]),
    );
    for (const key of keys) expect(searchedTerms).toContain(key.value);
  });
});

describe('counterparty record mentions of an open task', () => {
  it('keeps every mention of a key so the latest one before the receipt can rank the task', async () => {
    const queries: string[] = [];
    const repository = repositoryFor(
      [
        {
          issueNumber: 41,
          state: 'open',
          createdAt: '2026-12-22T09:00:00Z',
          body: 'Room B000004 is being negotiated.',
          comments: [
            {
              body: 'Room B000004 was negotiated. Scheduled at (UTC): 2026-12-22T09:00:00Z',
              createdAt: '2026-12-22T09:00:00Z',
            },
            {
              body: 'Room B000004 has a new message. Scheduled at (UTC): 2026-12-25T04:25:00Z',
              createdAt: '2026-12-25T04:25:00Z',
            },
          ],
        },
      ],
      queries,
    );

    const tasks = await repository.searchOpenTasksRecordingCounterpartyKeys(
      projectScope,
      [{ kind: 'platformRoomId', value: 'B000004' }],
      ownDomains,
      inboundCounterpartyKeyRulesTestFixture,
    );

    expect(
      tasks.map((task) =>
        task.recordedCounterpartyKeys?.map((record) => record.recordedAtIso),
      ),
    ).toEqual([['2026-12-22T09:00:00Z', '2026-12-25T04:25:00Z']]);
  });
});
