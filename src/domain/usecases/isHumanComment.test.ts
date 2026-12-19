import {
  AUTO_STATUS_CHECK_CONFLICT_MESSAGE,
  AUTO_STATUS_CHECK_MESSAGE_HEAD,
  RATE_LIMIT_SESSION_END_MESSAGE,
} from './autoStatusCheckComments';
import {
  ALL_DEPENDED_CLOSED_CLEARED_COMMENT_HEAD,
  ALL_DEPENDED_ICEBOX_CLEARED_COMMENT_HEAD,
  CIRCULAR_DEPENDENCY_REMOVED_COMMENT_HEAD,
  DEPENDENCY_REMOVED_COMMENT_HEAD,
  DEPENDED_ISSUE_URL_RESTORED_COMMENT_HEAD,
  DEPENDED_ISSUE_URLS_COMMENT_HEAD,
  REACTIVATION_TRIGGER_COMMENT_HEAD,
  SOME_DEPENDED_CLOSED_REMOVED_COMMENT_HEAD,
  SOME_DEPENDED_ICEBOX_REMOVED_COMMENT_HEAD,
} from './dependencyNotificationCommentHeads';
import type { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import { inboundTaskCommentBodyOf } from '../services/inboundMessage/inboundTaskComment';
import { isHumanComment } from './isHumanComment';

const trustAll = (): boolean => true;

describe('isHumanComment', () => {
  it('does not treat an elapsed-only console comment as a human reply', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content:
            'コンソールで開いてから 3分12秒 で「OK」を押しました<!-- tdpm-console-elapsed-time -->',
        },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats real text plus an appended elapsed line as human input', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content:
            'Owner reply\n\nコンソールで開いてから 3分12秒 で「OK」を押しました<!-- tdpm-console-elapsed-time -->',
        },
        trustAll,
      ),
    ).toBe(true);
  });

  it('treats a plain comment from a trusted author as human input', () => {
    expect(
      isHumanComment(
        { author: 'bot', content: 'Please use the second option.' },
        trustAll,
      ),
    ).toBe(true);
  });

  it('treats an agent report as machine generated', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content: '```json\n{"nextStep": null}\n```\n\nReport body.',
        },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats an agent report whose leading fenced block precedes the prefix as machine generated', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content:
            '```json\n{ }\n```\n\nFrom: :robot: agent (model)\n\nReport body.',
        },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats the dispatch repetition comment as machine generated', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content: `${AUTO_STATUS_CHECK_MESSAGE_HEAD} DISPATCH_AGAIN developer\n\nDispatching it again.`,
        },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats a legacy dispatch repetition comment as machine generated', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content:
            'Next step agent dispatch repeated: developer\n\nDispatching it again.',
        },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats an auto status check comment as machine generated', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content: `${AUTO_STATUS_CHECK_MESSAGE_HEAD} PULL_REQUEST_NOT_FOUND`,
        },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats a conflict notification comment as machine generated', () => {
    expect(
      isHumanComment(
        { author: 'bot', content: AUTO_STATUS_CHECK_CONFLICT_MESSAGE },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats a depended issue URLs comment as machine generated', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content: `${DEPENDED_ISSUE_URLS_COMMENT_HEAD}\n- https://github.com/owner/repo/issues/1`,
        },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats a reactivation trigger fields comment as machine generated', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content: `${REACTIVATION_TRIGGER_COMMENT_HEAD}\n- Depended Issue URL: https://github.com/owner/repo/issues/1\n- Next Action Date: 2026-09-25\n- Next Action Hour: not set`,
        },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats an all-depended-closed-cleared comment as machine generated', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content: `${ALL_DEPENDED_CLOSED_CLEARED_COMMENT_HEAD}\n- https://github.com/owner/repo/issues/1`,
        },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats a some-depended-closed-removed comment as machine generated', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content: `${SOME_DEPENDED_CLOSED_REMOVED_COMMENT_HEAD}\n- https://github.com/owner/repo/issues/1`,
        },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats an all-depended-icebox-cleared comment as machine generated', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content: `${ALL_DEPENDED_ICEBOX_CLEARED_COMMENT_HEAD}\n- https://github.com/owner/repo/issues/1`,
        },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats a some-depended-icebox-removed comment as machine generated', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content: `${SOME_DEPENDED_ICEBOX_REMOVED_COMMENT_HEAD}\n- https://github.com/owner/repo/issues/1`,
        },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats a dependency-removed comment as machine generated', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content: `${DEPENDENCY_REMOVED_COMMENT_HEAD}\n- https://github.com/owner/repo/issues/1`,
        },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats a circular-dependency-removed comment as machine generated', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content: `${CIRCULAR_DEPENDENCY_REMOVED_COMMENT_HEAD}\n- https://github.com/owner/repo/issues/1`,
        },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats a rate-limit session-end record as machine generated (AC8 structural exclusion)', () => {
    expect(
      isHumanComment(
        { author: 'bot', content: RATE_LIMIT_SESSION_END_MESSAGE },
        trustAll,
      ),
    ).toBe(false);
  });

  it('treats an estimation field cleared comment as machine generated', () => {
    expect(
      isHumanComment(
        {
          author: 'bot',
          content:
            '`Remaining Estimation Minutes` field value `120` is removed to re-estimate.',
        },
        trustAll,
      ),
    ).toBe(false);
  });

  it.each([
    { author: 'bot', isHumanExpected: false },
    { author: 'stranger', isHumanExpected: true },
  ])(
    'classifies a depended issue URL restored comment from $author as human: $isHumanExpected',
    ({ author, isHumanExpected }) => {
      expect(
        isHumanComment(
          {
            author,
            content: `${DEPENDED_ISSUE_URL_RESTORED_COMMENT_HEAD}\n- https://github.com/owner/repo/issues/1`,
          },
          (candidate: string): boolean => candidate === 'bot',
        ),
      ).toBe(isHumanExpected);
    },
  );

  it('treats any comment from an untrusted author as human input', () => {
    expect(
      isHumanComment(
        {
          author: 'stranger',
          content: 'From: :robot: agent (model)\n\nImpersonated report.',
        },
        (author: string): boolean => author === 'bot',
      ),
    ).toBe(true);
  });

  it.each([
    {
      name: 'gmail inbound ingest comment from a trusted author',
      input: inboundTaskCommentBodyOf({
        messageId: 'gmail-message-1',
        channel: 'gmail',
        conversationId: 'thread-1',
        senderAddress: 'sender@example.com',
        senderDisplayName: null,
        sentAtIso: '2026-12-13T00:00:00Z',
        subject: 'Inbound email',
        body: 'Email body',
        labelIds: [],
        isSentByMailbox: false,
      } satisfies InboundMessage),
      author: 'bot',
      isHumanExpected: false,
    },
    {
      name: 'chat inbound ingest comment from a trusted author',
      input: inboundTaskCommentBodyOf({
        messageId: 'chat-message-1',
        channel: 'chat',
        conversationId: 'spaces/x/threads/y',
        senderAddress: 'users/123',
        senderDisplayName: 'Chat sender',
        sentAtIso: '2026-12-13T00:00:00Z',
        subject: 'Inbound chat',
        body: 'Chat body',
        labelIds: [],
        isSentByMailbox: false,
      } satisfies InboundMessage),
      author: 'bot',
      isHumanExpected: false,
    },
    {
      name: 'ordinary owner comment mentioning Sender in the middle',
      input: 'Please follow up with Sender: someone about this.',
      author: 'bot',
      isHumanExpected: true,
    },
    {
      name: 'ordinary owner comment starting with an incomplete Sender header',
      input: 'Sender: someone\nOrdinary owner reply.',
      author: 'bot',
      isHumanExpected: true,
    },
    {
      name: 'inbound ingest comment from an untrusted author',
      input: inboundTaskCommentBodyOf({
        messageId: 'gmail-message-2',
        channel: 'gmail',
        conversationId: 'thread-2',
        senderAddress: 'sender@example.com',
        senderDisplayName: null,
        sentAtIso: '2026-12-13T00:00:00Z',
        subject: 'Inbound email from stranger',
        body: 'Email body',
        labelIds: [],
        isSentByMailbox: false,
      } satisfies InboundMessage),
      author: 'stranger',
      isHumanExpected: true,
    },
  ])(
    '$name: human: $isHumanExpected',
    ({ input, author, isHumanExpected }) => {
      expect(
        isHumanComment(
          { author, content: input },
          (candidate: string): boolean => candidate === 'bot',
        ),
      ).toBe(isHumanExpected);
    },
  );
});
