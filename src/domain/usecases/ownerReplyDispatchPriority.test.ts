import type { IssueComment } from './adapter-interfaces/IssueRepository';
import { BULK_OWNER_OK_APPROVAL_COMMENT_HEAD } from './dependencyNotificationCommentHeads';
import {
  orderOwnerRepliedFirst,
  ownerReplyTimeOf,
} from './ownerReplyDispatchPriority';

const ownerName = 'owner-user';
const otherName = 'outside-user';
const isOwner = (author: string): boolean => author === ownerName;

let nextId = 1;
const comment = (
  author: string,
  body: string,
  createdAt: string,
): IssueComment => ({
  id: nextId++,
  author,
  body,
  createdAt: new Date(createdAt),
});

const agentReport = (time: string): IssueComment =>
  comment(
    ownerName,
    'From: :robot: sample-agent (sample-model)\n\n## Executive summary\n- Stage: Develop',
    time,
  );

describe('ownerReplyTimeOf', () => {
  it('returns the reply time when the owner reply is the newest comment after the agent report', () => {
    const reply = comment(
      ownerName,
      'Please go ahead.',
      '2026-01-02T00:00:00Z',
    );
    expect(
      ownerReplyTimeOf([agentReport('2026-01-01T00:00:00Z'), reply], isOwner),
    ).toEqual(new Date('2026-01-02T00:00:00Z'));
  });

  it('returns null when no comments exist', () => {
    expect(ownerReplyTimeOf([], isOwner)).toBeNull();
  });

  it('returns null when the newest comment is the agent report', () => {
    const reply = comment(ownerName, 'Earlier reply.', '2026-01-01T00:00:00Z');
    expect(
      ownerReplyTimeOf([reply, agentReport('2026-01-02T00:00:00Z')], isOwner),
    ).toBeNull();
  });

  it('returns null when the newest comment is written by an agent prefix without a JSON block', () => {
    const reply = comment(ownerName, 'Earlier reply.', '2026-01-01T00:00:00Z');
    const plainAgent = comment(
      ownerName,
      'From: :robot: sample-agent\nprogress note',
      '2026-01-03T00:00:00Z',
    );
    expect(ownerReplyTimeOf([reply, plainAgent], isOwner)).toBeNull();
  });

  it('ignores a TDPM automatic record written after the owner reply', () => {
    const reply = comment(
      ownerName,
      'Please go ahead.',
      '2026-01-02T00:00:00Z',
    );
    const automatic = comment(
      ownerName,
      'Auto Status Check: REJECTED\n- sample detail',
      '2026-01-03T00:00:00Z',
    );
    expect(
      ownerReplyTimeOf(
        [agentReport('2026-01-01T00:00:00Z'), reply, automatic],
        isOwner,
      ),
    ).toEqual(new Date('2026-01-02T00:00:00Z'));
  });

  it('returns null when the newest human comment is from an untrusted author', () => {
    const reply = comment(
      ownerName,
      'Please go ahead.',
      '2026-01-02T00:00:00Z',
    );
    const outside = comment(
      otherName,
      'A drive-by remark.',
      '2026-01-03T00:00:00Z',
    );
    expect(ownerReplyTimeOf([reply, outside], isOwner)).toBeNull();
  });

  it('accepts the bulk owner approval record as an owner reply', () => {
    const approval = comment(
      ownerName,
      `${BULK_OWNER_OK_APPROVAL_COMMENT_HEAD}\n- Approved: 1`,
      '2026-01-02T00:00:00Z',
    );
    expect(
      ownerReplyTimeOf(
        [agentReport('2026-01-01T00:00:00Z'), approval],
        isOwner,
      ),
    ).toEqual(new Date('2026-01-02T00:00:00Z'));
  });
});

describe('orderOwnerRepliedFirst', () => {
  const item = (url: string) => ({ url });

  it('places replied items first in reply-time order and keeps the rest in their order', () => {
    const a = item('a');
    const b = item('b');
    const c = item('c');
    const d = item('d');
    const replyTimes = new Map<string, Date>([
      ['d', new Date('2026-01-03T00:00:00Z')],
      ['b', new Date('2026-01-01T00:00:00Z')],
    ]);
    expect(
      orderOwnerRepliedFirst([a, b, c, d], replyTimes).map((x) => x.url),
    ).toEqual(['b', 'd', 'a', 'c']);
  });

  it('returns the original order when nothing is replied', () => {
    const items = [item('x'), item('y')];
    expect(orderOwnerRepliedFirst(items, new Map())).toEqual(items);
  });
});
