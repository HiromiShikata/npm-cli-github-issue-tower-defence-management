import type { CandidateTask } from '../../entities/inboundMessage/InboundMessage';
import {
  inboundSameConversationKeyOfTaskBody,
  inboundSameConversationTaskOf,
} from './inboundSameConversation';
import { inboundTaskCommentBodyOf } from './inboundTaskComment';

const notice = (input: {
  messageId: string;
  channel: 'gmail' | 'chat';
  senderAddress: string;
  conversationId: string;
}) => ({
  ...input,
  senderDisplayName: null,
  sentAtIso: '2026-12-25T00:00:00Z',
  subject: 'Sign-in notice',
  body: `Body of ${input.messageId}.`,
  labelIds: [],
  isSentByMailbox: false,
});

const taskOf = (issueUrl: string, body: string): CandidateTask => ({
  issueUrl,
  title: 'Task',
  body: `Created from an inbound message by the inbound message ingest.\n\n${body}`,
});

describe('inboundSameConversationKeyOfTaskBody', () => {
  it.each([
    {
      name: 'reads the sender, channel and conversation of a task body',
      body: inboundTaskCommentBodyOf(
        notice({
          messageId: 'first',
          channel: 'gmail',
          senderAddress: 'service@example.com',
          conversationId: 'thread-a',
        }),
      ),
      expected: JSON.stringify(['gmail', 'service@example.com', 'thread-a']),
    },
    {
      name: 'reads the header of a task body that carries a prefix line',
      body: `Created from an inbound message.\n\n${inboundTaskCommentBodyOf(
        notice({
          messageId: 'first',
          channel: 'chat',
          senderAddress: 'users/1',
          conversationId: 'spaces/2/threads/3',
        }),
      )}`,
      expected: JSON.stringify(['chat', 'users/1', 'spaces/2/threads/3']),
    },
    {
      name: 'returns null for a task whose conversation id is empty',
      body: inboundTaskCommentBodyOf(
        notice({
          messageId: 'first',
          channel: 'gmail',
          senderAddress: 'service@example.com',
          conversationId: '',
        }),
      ),
      expected: null,
    },
    {
      name: 'returns null for a body without the inbound header',
      body: 'Ordinary issue body without any header.',
      expected: null,
    },
  ])('$name', ({ body, expected }) => {
    expect(inboundSameConversationKeyOfTaskBody(body)).toBe(expected);
  });
});

describe('inboundSameConversationTaskOf', () => {
  const sender = 'service@example.com';
  const earlier = taskOf(
    'https://github.com/example-org/example-tasks/issues/7',
    inboundTaskCommentBodyOf(
      notice({
        messageId: 'first',
        channel: 'gmail',
        senderAddress: sender,
        conversationId: 'thread-a',
      }),
    ),
  );

  it.each([
    {
      name: 'matches the same sender, channel and conversation',
      message: notice({
        messageId: 'later',
        channel: 'gmail',
        senderAddress: sender,
        conversationId: 'thread-a',
      }),
      expected: earlier,
    },
    {
      name: 'does not match another conversation of the same sender',
      message: notice({
        messageId: 'later',
        channel: 'gmail',
        senderAddress: sender,
        conversationId: 'thread-b',
      }),
      expected: undefined,
    },
    {
      name: 'does not match another sender in the same conversation',
      message: notice({
        messageId: 'later',
        channel: 'gmail',
        senderAddress: 'other@example.com',
        conversationId: 'thread-a',
      }),
      expected: undefined,
    },
    {
      name: 'does not match the same identifiers on another channel',
      message: notice({
        messageId: 'later',
        channel: 'chat',
        senderAddress: sender,
        conversationId: 'thread-a',
      }),
      expected: undefined,
    },
  ])('$name', ({ message, expected }) => {
    expect(inboundSameConversationTaskOf(message, [earlier])).toBe(expected);
  });

  it('matches a later header block in the task body', () => {
    const task = taskOf(
      'https://github.com/example-org/example-tasks/issues/9',
      `${inboundTaskCommentBodyOf(notice({ messageId: 'other', channel: 'gmail', senderAddress: sender, conversationId: 'thread-other' }))}\n\n${inboundTaskCommentBodyOf(notice({ messageId: 'target', channel: 'gmail', senderAddress: sender, conversationId: 'thread-target' }))}`,
    );
    expect(
      inboundSameConversationTaskOf(
        notice({
          messageId: 'later',
          channel: 'gmail',
          senderAddress: sender,
          conversationId: 'thread-target',
        }),
        [task],
      ),
    ).toBe(task);
  });

  it('does not match a message whose conversation id is empty', () => {
    expect(
      inboundSameConversationTaskOf(
        notice({
          messageId: 'later',
          channel: 'gmail',
          senderAddress: sender,
          conversationId: '',
        }),
        [
          taskOf(
            'https://github.com/example-org/example-tasks/issues/8',
            inboundTaskCommentBodyOf(
              notice({
                messageId: 'first',
                channel: 'gmail',
                senderAddress: sender,
                conversationId: '',
              }),
            ),
          ),
        ],
      ),
    ).toBeUndefined();
  });

  it('returns undefined when no open task is given', () => {
    expect(
      inboundSameConversationTaskOf(
        notice({
          messageId: 'later',
          channel: 'gmail',
          senderAddress: sender,
          conversationId: 'thread-a',
        }),
        [],
      ),
    ).toBeUndefined();
  });
});
