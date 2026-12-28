import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';
import {
  buildInboundTriagePrompt,
  parseInboundTriageOutput,
} from './inboundTriage';
import {
  inboundNewTaskBodyOf,
  inboundTaskCommentBodyOf,
} from './inboundTaskComment';

const message = (messageId: string): InboundMessage => ({
  messageId,
  channel: 'gmail',
  conversationId: `thread-${messageId}`,
  senderAddress: `${messageId}@example.com`,
  senderDisplayName: null,
  sentAtIso: '2026-12-25T00:00:00Z',
  subject: 'Payment notice',
  body: 'Payment of 12.34 at 2026-12-25T00:00:00Z.',
  labelIds: [],
  isSentByMailbox: false,
});

const task: CandidateTask = {
  issueUrl: 'https://github.com/example-org/example-tasks/issues/21',
  title: 'Payment task',
  body: 'Created from an inbound message by the inbound message ingest.\n\nPayment of 12.34.',
};

describe('same-event inbound triage contract', () => {
  it('accepts a same-event message reference for action and record judgements', () => {
    const items = [
      { message: message('first'), candidates: [] },
      { message: message('second'), candidates: [] },
    ];
    const result = parseInboundTriageOutput(
      JSON.stringify({
        judgements: [
          {
            messageId: 'second',
            category: 'record',
            sameEventMessageId: 'first',
          },
          {
            messageId: 'first',
            category: 'action',
            candidateIssueUrl: 'new',
          },
        ],
      }),
      items,
    );

    expect(result).toEqual({
      judgements: [
        {
          messageId: 'second',
          category: 'record',
          destination: { kind: 'sameEventMessage', messageId: 'first' },
        },
        {
          messageId: 'first',
          category: 'action',
          destination: { kind: 'newTask' },
        },
      ],
      unjudgedMessageIds: [],
    });
  });

  it.each([
    { name: 'self reference', messageId: 'first' },
    { name: 'message outside the batch', messageId: 'missing' },
  ])('rejects a $name as an unjudged message', ({ messageId }) => {
    const items = [{ message: message('first'), candidates: [] }];
    const result = parseInboundTriageOutput(
      JSON.stringify({
        judgements: [
          {
            messageId: 'first',
            category: 'action',
            candidateIssueUrl: 'new',
            sameEventMessageId: messageId,
          },
        ],
      }),
      items,
    );

    expect(result).toEqual({ judgements: [], unjudgedMessageIds: ['first'] });
  });

  it('documents same-event references and renders recent task details', () => {
    const prompt = buildInboundTriagePrompt({
      criteriaText: 'criteria',
      items: [{ message: message('first'), candidates: [] }],
      recentInboundTasks: [task],
    });

    expect(prompt).toContain('sameEventMessageId');
    expect(prompt).toContain('another message of this batch');
    expect(prompt).toContain('same amount and time');
    expect(prompt).toContain(task.issueUrl);
    expect(prompt).toContain(task.title);
    expect(prompt).toContain('Payment of 12.34.');
    expect(prompt).toContain(
      'record a message on one of these tasks only when',
    );
  });

  it('renders later inbound headers as recorded lines in body order', () => {
    const first = message('first');
    const second = {
      ...message('second'),
      sentAtIso: '2026-12-25T01:00:00Z',
      senderAddress: 'second@example.com',
      subject: 'Second notice',
    };
    const third = {
      ...message('third'),
      sentAtIso: '2026-12-25T02:00:00Z',
      senderAddress: 'third@example.com',
      subject: 'Third notice',
    };
    const prompt = buildInboundTriagePrompt({
      criteriaText: 'criteria',
      items: [{ message: first, candidates: [] }],
      recentInboundTasks: [
        {
          ...task,
          body: `${inboundNewTaskBodyOf(first)}\n\n${inboundTaskCommentBodyOf(second)}\n\n${inboundTaskCommentBodyOf(third)}`,
        },
      ],
    });
    expect(prompt).toContain(
      '  recorded: 2026-12-25T01:00:00Z second@example.com Second notice',
    );
    expect(prompt).toContain(
      '  recorded: 2026-12-25T02:00:00Z third@example.com Third notice',
    );
    expect(prompt.indexOf('second@example.com Second notice')).toBeLessThan(
      prompt.indexOf('third@example.com Third notice'),
    );
  });

  it.each([
    {
      name: 'non-empty recent inbound tasks',
      recentInboundTasks: [task],
      hasRecentInboundTaskRule: true,
    },
    {
      name: 'empty recent inbound tasks',
      recentInboundTasks: [],
      hasRecentInboundTaskRule: false,
    },
    {
      name: 'absent recent inbound tasks',
      recentInboundTasks: undefined,
      hasRecentInboundTaskRule: false,
    },
  ])(
    'states the recent inbound task candidate contract for $name',
    ({ recentInboundTasks, hasRecentInboundTaskRule }) => {
      const prompt = buildInboundTriagePrompt({
        criteriaText: 'criteria',
        items: [{ message: message('first'), candidates: [] }],
        ...(recentInboundTasks === undefined ? {} : { recentInboundTasks }),
      });

      const recentInboundTaskRules = [
        "name that task's URL as candidateIssueUrl, whether the category is action or record,",
        'or one of the task URLs listed under Recent inbound tasks when the message notifies the same event as that task',
        'For a message with no candidate task and no Recent inbound task notifying the same event,',
      ];

      for (const recentInboundTaskRule of recentInboundTaskRules) {
        if (hasRecentInboundTaskRule)
          expect(prompt).toContain(recentInboundTaskRule);
        else expect(prompt).not.toContain(recentInboundTaskRule);
      }
      if (hasRecentInboundTaskRule)
        expect(prompt).toContain('## Recent inbound tasks');
      else expect(prompt).not.toContain('## Recent inbound tasks');
    },
  );

  it.each([
    {
      name: 'action new',
      judgement: {
        messageId: 'first',
        category: 'action',
        candidateIssueUrl: 'new',
      },
      expected: {
        messageId: 'first',
        category: 'action',
        destination: { kind: 'newTask' },
      },
    },
    {
      name: 'record candidate',
      judgement: {
        messageId: 'first',
        category: 'record',
        candidateIssueUrl: task.issueUrl,
      },
      expected: {
        messageId: 'first',
        category: 'record',
        destination: { kind: 'existingTask', issueUrl: task.issueUrl },
      },
    },
    {
      name: 'record without destination',
      judgement: {
        messageId: 'first',
        category: 'record',
        candidateIssueUrl: null,
      },
      expected: {
        messageId: 'first',
        category: 'record',
        destination: { kind: 'withoutDestination' },
      },
    },
    {
      name: 'ignore',
      judgement: { messageId: 'first', category: 'ignore' },
      expected: { messageId: 'first', category: 'ignore' },
    },
  ])(
    'treats null, none, and empty same-event values as omitted for $name',
    ({ judgement, expected }) => {
      const items = [{ message: message('first'), candidates: [task] }];
      const results = [undefined, null, 'none', ''].map((sameEventMessageId) =>
        parseInboundTriageOutput(
          JSON.stringify({
            judgements: [
              sameEventMessageId === undefined
                ? judgement
                : { ...judgement, sameEventMessageId },
            ],
          }),
          items,
        ),
      );

      expect(results).toEqual(
        results.map(() => ({ judgements: [expected], unjudgedMessageIds: [] })),
      );
    },
  );

  it('keeps the message an ignore judgement refers to unjudged, so it is judged or retried', () => {
    const result = parseInboundTriageOutput(
      JSON.stringify({
        judgements: [
          {
            messageId: 'second',
            category: 'ignore',
            sameEventMessageId: 'first',
          },
        ],
      }),
      [
        { message: message('first'), candidates: [] },
        { message: message('second'), candidates: [] },
      ],
    );

    expect(result).toEqual({
      judgements: [{ messageId: 'second', category: 'ignore' }],
      unjudgedMessageIds: ['first'],
    });
  });

  it('renders 500 characters of recent inbound message text after the headers', () => {
    const distinctiveBody = Array.from({ length: 600 }, (_, index) =>
      String.fromCharCode(65 + (index % 26)),
    ).join('');
    const distinctiveMessage = message('distinctive');
    const recentTask = {
      ...task,
      body: inboundNewTaskBodyOf({
        ...distinctiveMessage,
        body: distinctiveBody,
      }),
    };
    const prompt = buildInboundTriagePrompt({
      criteriaText: 'criteria',
      items: [{ message: message('first'), candidates: [] }],
      recentInboundTasks: [recentTask],
    });

    expect(prompt).toContain(distinctiveBody.slice(0, 500));
  });

  it.each([
    { category: 'action', candidateIssueUrl: task.issueUrl },
    { category: 'record', candidateIssueUrl: task.issueUrl },
  ])(
    'accepts a recent task as a $category candidate',
    ({ category, candidateIssueUrl }) => {
      const result = parseInboundTriageOutput(
        JSON.stringify({
          judgements: [{ messageId: 'first', category, candidateIssueUrl }],
        }),
        [{ message: message('first'), candidates: [] }],
        [task],
      );

      expect(result).toEqual({
        judgements: [
          {
            messageId: 'first',
            category,
            destination: { kind: 'existingTask', issueUrl: task.issueUrl },
          },
        ],
        unjudgedMessageIds: [],
      });
    },
  );

  it('drops a candidate URL absent from both candidate lists', () => {
    const result = parseInboundTriageOutput(
      JSON.stringify({
        judgements: [
          {
            messageId: 'first',
            category: 'record',
            candidateIssueUrl:
              'https://github.com/example-org/example-tasks/issues/999',
          },
        ],
      }),
      [{ message: message('first'), candidates: [] }],
      [task],
    );

    expect(result).toEqual({ judgements: [], unjudgedMessageIds: ['first'] });
  });

  it('leaves a record judgement unjudged when it names a URL offered in neither candidate list while both lists have tasks', () => {
    const offeredCandidate: CandidateTask = {
      issueUrl: 'https://github.com/example-org/example-tasks/issues/22',
      title: 'Offered candidate task',
      body: 'first@example.com',
    };
    const result = parseInboundTriageOutput(
      JSON.stringify({
        judgements: [
          {
            messageId: 'first',
            category: 'record',
            candidateIssueUrl:
              'https://github.com/example-org/example-tasks/issues/999',
          },
        ],
      }),
      [{ message: message('first'), candidates: [offeredCandidate] }],
      [task],
    );

    expect(result).toEqual({ judgements: [], unjudgedMessageIds: ['first'] });
  });
});
