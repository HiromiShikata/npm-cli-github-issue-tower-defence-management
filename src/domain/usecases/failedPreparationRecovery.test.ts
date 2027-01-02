import { Comment } from '../entities/Comment';
import { RATE_LIMIT_SESSION_END_MESSAGE } from './autoStatusCheckComments';
import { AGENT_COMMENT_WAKE_COMMENT_HEAD } from './dependencyNotificationCommentHeads';
import {
  countFailedPreparationRecoveryReturns,
  FAILED_PREPARATION_RECOVERY_COMMENT_PREFIX,
  FailedPreparationTransitionKind,
  findFailedPreparationTransition,
} from './failedPreparationRecovery';

const TRUSTED = 'tdpm-bot';
const UNTRUSTED = 'someone-else';
const isTrustedAuthor = (author: string): boolean => author === TRUSTED;
const AGENT_REPORT = 'AGENT REPORT';
const isAgentReport = (content: string): boolean => content === AGENT_REPORT;
const T1 = new Date('2027-01-01T00:00:00.000Z');
const at = (milliseconds: number): Date =>
  new Date(T1.getTime() + milliseconds);

const ORPHANED_COMMENT =
  'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION\n\nFailed to pass the check automatically for 3 times';
const API_ERROR_COMMENT =
  'Preparation moved to Failed Preparation after reaching the consecutive failure threshold.\nSession stop reason: Task failed 3 consecutive times with terminal_reason=api_error; moving to Failed Preparation status. URL=https://github.com/user/repo/issues/1';
const RECOVERY_COMMENT = `${FAILED_PREPARATION_RECOVERY_COMMENT_PREFIX}\n\nReturned from Failed Preparation to Awaiting Workspace.`;
const HUMAN_COMMENT = 'Please look at the logs before retrying.';
const PROMPT_LENGTH_SESSION_END_MESSAGE =
  'Session ended because the resumed conversation exceeded the model prompt length limit; returning to Awaiting Workspace without incrementing the consecutive-no-report counter.';
const WAKE_COMMENT =
  `${AGENT_COMMENT_WAKE_COMMENT_HEAD}\n\n- https://github.com/user/repo/issues/1#issuecomment-1\n\nThe item is set to Awaiting Workspace so that its assigned agent re-evaluates it and routes it again.`;

const comment = (
  author: string,
  content: string,
  createdAt: Date,
): Comment => ({
  author,
  content,
  createdAt,
  updatedAt: createdAt,
});

describe('countFailedPreparationRecoveryReturns', () => {
  test.each([
    { name: 'no comments', comments: [], expected: 0 },
    {
      name: 'one trusted recovery comment',
      comments: [comment(TRUSTED, RECOVERY_COMMENT, at(0))],
      expected: 1,
    },
    {
      name: 'two trusted recovery comments',
      comments: [
        comment(TRUSTED, RECOVERY_COMMENT, at(0)),
        comment(TRUSTED, RECOVERY_COMMENT, at(1)),
      ],
      expected: 2,
    },
    {
      name: 'automatic transition comments do not reset the count',
      comments: [
        comment(TRUSTED, RECOVERY_COMMENT, at(0)),
        comment(TRUSTED, ORPHANED_COMMENT, at(1)),
        comment(TRUSTED, API_ERROR_COMMENT, at(2)),
      ],
      expected: 1,
    },
    {
      name: 'the rate-limit session end comment does not reset the count',
      comments: [
        comment(TRUSTED, RECOVERY_COMMENT, at(0)),
        comment(TRUSTED, RATE_LIMIT_SESSION_END_MESSAGE, at(1)),
        comment(TRUSTED, RECOVERY_COMMENT, at(2)),
      ],
      expected: 2,
    },
    {
      name: 'the prompt-length session end comment does not reset the count',
      comments: [
        comment(TRUSTED, RECOVERY_COMMENT, at(0)),
        comment(TRUSTED, PROMPT_LENGTH_SESSION_END_MESSAGE, at(1)),
        comment(TRUSTED, RECOVERY_COMMENT, at(2)),
      ],
      expected: 2,
    },
    {
      name: 'the agent-comment wake comment does not reset the count',
      comments: [
        comment(TRUSTED, RECOVERY_COMMENT, at(0)),
        comment(TRUSTED, WAKE_COMMENT, at(1)),
        comment(TRUSTED, RECOVERY_COMMENT, at(2)),
      ],
      expected: 2,
    },
    {
      name: 'a trusted human comment resets the count',
      comments: [
        comment(TRUSTED, RECOVERY_COMMENT, at(0)),
        comment(TRUSTED, HUMAN_COMMENT, at(1)),
      ],
      expected: 0,
    },
    {
      name: 'an untrusted human comment resets the count',
      comments: [
        comment(TRUSTED, RECOVERY_COMMENT, at(0)),
        comment(UNTRUSTED, HUMAN_COMMENT, at(1)),
      ],
      expected: 0,
    },
    {
      name: 'an agent report resets the count',
      comments: [
        comment(TRUSTED, RECOVERY_COMMENT, at(0)),
        comment(TRUSTED, AGENT_REPORT, at(1)),
      ],
      expected: 0,
    },
    {
      name: 'a recovery-prefixed comment from an untrusted author is a human comment',
      comments: [
        comment(TRUSTED, RECOVERY_COMMENT, at(0)),
        comment(UNTRUSTED, RECOVERY_COMMENT, at(1)),
      ],
      expected: 0,
    },
  ])('$name', ({ comments, expected }) => {
    expect(
      countFailedPreparationRecoveryReturns(
        comments,
        isTrustedAuthor,
        isAgentReport,
      ),
    ).toBe(expected);
  });
});

describe('findFailedPreparationTransition', () => {
  const enteredAt = at(-1000);
  const cases: Array<{
    name: string;
    comments: Comment[];
    enteredAt?: Date | null;
    expectedKind: FailedPreparationTransitionKind | null;
  }> = [
    {
      name: 'a trusted orphaned transition alone',
      comments: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
      expectedKind: 'orphanedPreparation',
    },
    {
      name: 'a trusted recovery comment after the transition',
      comments: [
        comment(TRUSTED, ORPHANED_COMMENT, at(0)),
        comment(TRUSTED, RECOVERY_COMMENT, at(1)),
      ],
      expectedKind: 'orphanedPreparation',
    },
    {
      name: 'an automatic transition after the transition does not block',
      comments: [
        comment(TRUSTED, ORPHANED_COMMENT, at(0)),
        comment(TRUSTED, API_ERROR_COMMENT, at(1)),
      ],
      expectedKind: 'apiErrorStreak',
    },
    {
      name: 'an agent report after the transition does not block',
      comments: [
        comment(TRUSTED, ORPHANED_COMMENT, at(0)),
        comment(TRUSTED, AGENT_REPORT, at(1)),
      ],
      expectedKind: 'orphanedPreparation',
    },
    {
      name: 'a trusted human comment after the transition blocks',
      comments: [
        comment(TRUSTED, ORPHANED_COMMENT, at(0)),
        comment(TRUSTED, HUMAN_COMMENT, at(1)),
      ],
      expectedKind: null,
    },
    {
      name: 'an untrusted human comment after the transition blocks',
      comments: [
        comment(TRUSTED, ORPHANED_COMMENT, at(0)),
        comment(UNTRUSTED, HUMAN_COMMENT, at(1)),
      ],
      expectedKind: null,
    },
    {
      name: 'a recovery-prefixed comment from an untrusted author blocks',
      comments: [
        comment(TRUSTED, ORPHANED_COMMENT, at(0)),
        comment(UNTRUSTED, RECOVERY_COMMENT, at(1)),
      ],
      expectedKind: null,
    },
    {
      name: 'a transition written by an untrusted author is not a transition',
      comments: [comment(UNTRUSTED, ORPHANED_COMMENT, at(0))],
      expectedKind: null,
    },
    {
      name: 'the entry into Failed Preparation after the transition is not a transition',
      comments: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
      enteredAt: at(1000),
      expectedKind: null,
    },
    {
      name: 'a missing entry time is not a transition',
      comments: [comment(TRUSTED, ORPHANED_COMMENT, at(0))],
      enteredAt: null,
      expectedKind: null,
    },
  ];

  test.each(cases)(
    '$name',
    ({ comments, enteredAt: entered, expectedKind }) => {
      const transition = findFailedPreparationTransition(
        comments,
        isTrustedAuthor,
        isAgentReport,
        entered === undefined ? enteredAt : entered,
      );
      expect(transition?.kind ?? null).toBe(expectedKind);
    },
  );
});
