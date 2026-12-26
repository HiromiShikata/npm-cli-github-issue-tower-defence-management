import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';
import {
  buildInboundTriagePrompt,
  parseInboundTriageOutput,
} from './inboundTriage';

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
    const buildPrompt = buildInboundTriagePrompt as (input: {
      criteriaText: string;
      items: readonly {
        message: InboundMessage;
        candidates: readonly CandidateTask[];
      }[];
      recentInboundTasks: readonly CandidateTask[];
    }) => string;
    const prompt = buildPrompt({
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
});
