import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';
import {
  buildInboundSentRecordPartyPrompt,
  parseInboundSentRecordPartyOutput,
} from './inboundSentRecordParty';

type ConversationCandidateTask = CandidateTask & {
  conversationMentionExcerpts: string[];
};

const tasks: ConversationCandidateTask[] = [
  {
    issueUrl: 'https://github.com/example/tasks/issues/1',
    title: 'First task',
    conversationMentionExcerpts: ['first excerpt'],
  },
  {
    issueUrl: 'https://github.com/example/tasks/issues/2',
    title: 'Second task',
    conversationMentionExcerpts: ['second excerpt'],
  },
];

const message: InboundMessage = {
  messageId: 'message-1',
  channel: 'gmail',
  conversationId: 'thread-1',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-20T00:00:00Z',
  subject: 'Important reply subject',
  body: 'Reply body',
  labelIds: [],
  isSentByMailbox: false,
};

describe('parseInboundSentRecordPartyOutput', () => {
  it.each([
    {
      name: 'accepts all true judgements',
      rawText:
        '{"judgements":[{"issueUrl":"https://github.com/example/tasks/issues/1","party":true},{"issueUrl":"https://github.com/example/tasks/issues/2","party":true}]}',
      expected: tasks.map(({ issueUrl }) => issueUrl),
    },
    {
      name: 'returns only true judgements in listed order',
      rawText:
        '{"judgements":[{"issueUrl":"https://github.com/example/tasks/issues/1","party":false},{"issueUrl":"https://github.com/example/tasks/issues/2","party":true}]}',
      expected: [tasks[1].issueUrl],
    },
  ])('$name', ({ rawText, expected }) => {
    expect(parseInboundSentRecordPartyOutput(rawText, tasks)).toEqual(expected);
  });

  it.each([
    { name: 'rejects invalid JSON', rawText: '{not json' },
    { name: 'rejects a non-object', rawText: '[]' },
    {
      name: 'rejects a missing judgement',
      rawText:
        '{"judgements":[{"issueUrl":"https://github.com/example/tasks/issues/1","party":true}]}',
    },
    {
      name: 'rejects an unlisted URL',
      rawText:
        '{"judgements":[{"issueUrl":"https://github.com/example/tasks/issues/1","party":true},{"issueUrl":"https://github.com/example/tasks/issues/3","party":true}]}',
    },
    {
      name: 'rejects a non-boolean party',
      rawText:
        '{"judgements":[{"issueUrl":"https://github.com/example/tasks/issues/1","party":"true"},{"issueUrl":"https://github.com/example/tasks/issues/2","party":true}]}',
    },
    {
      name: 'rejects a duplicate URL',
      rawText:
        '{"judgements":[{"issueUrl":"https://github.com/example/tasks/issues/1","party":true},{"issueUrl":"https://github.com/example/tasks/issues/1","party":false},{"issueUrl":"https://github.com/example/tasks/issues/2","party":true}]}',
    },
  ])('$name', ({ rawText }) => {
    expect(() => parseInboundSentRecordPartyOutput(rawText, tasks)).toThrow(
      Error,
    );
  });
});

it('includes task titles, excerpts, subject, and the exact output shape in the prompt', () => {
  const prompt = buildInboundSentRecordPartyPrompt(message, tasks);

  expect(prompt).toContain(tasks[0].title);
  expect(prompt).toContain(tasks[1].title);
  expect(prompt).toContain(tasks[0].conversationMentionExcerpts[0]);
  expect(prompt).toContain(tasks[1].conversationMentionExcerpts[0]);
  expect(prompt).toContain(message.subject);
  expect(prompt).toContain(
    '{"judgements":[{"issueUrl":"<listed URL>","party":true}]}',
  );
});
