import { issueHasUnansweredOwnerConfirmationRequest } from './issueHasUnansweredOwnerConfirmationRequest';
import { Comment } from '../entities/Comment';
import { RATE_LIMIT_SESSION_END_MESSAGE } from './autoStatusCheckComments';
import { ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX } from './CreateEstimationIssueUseCase';
import {
  ALL_DEPENDED_CLOSED_CLEARED_COMMENT_HEAD,
  ALL_DEPENDED_ICEBOX_CLEARED_COMMENT_HEAD,
  BULK_OWNER_OK_APPROVAL_COMMENT_HEAD,
  CIRCULAR_DEPENDENCY_REMOVED_COMMENT_HEAD,
  DEPENDED_ISSUE_URLS_COMMENT_HEAD,
  DEPENDED_ISSUE_URL_RESTORED_COMMENT_HEAD,
  DEPENDENCY_REMOVED_COMMENT_HEAD,
  REACTIVATION_TRIGGER_COMMENT_HEAD,
  SOME_DEPENDED_CLOSED_REMOVED_COMMENT_HEAD,
  SOME_DEPENDED_ICEBOX_REMOVED_COMMENT_HEAD,
} from './dependencyNotificationCommentHeads';

const trustTestUser = (author: string): boolean => author === 'test-user';

const at = (isoTimestamp: string): Date => new Date(isoTimestamp);

const reportWithoutFlag = (updatedAt: Date): Comment => ({
  author: 'test-user',
  content: 'From: :robot: developer (model)\n```json\n{"nextStep": null}\n```',
  createdAt: updatedAt,
  updatedAt,
});

const reportWithFlagTrue = (updatedAt: Date): Comment => ({
  author: 'test-user',
  content:
    'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
  createdAt: updatedAt,
  updatedAt,
});

const humanReply = (author: string, updatedAt: Date): Comment => ({
  author,
  content: 'Please proceed as planned.',
  createdAt: updatedAt,
  updatedAt,
});

const editedReportWithFlagTrue = (
  createdAt: Date,
  updatedAt: Date,
): Comment => ({
  author: 'test-user',
  content:
    'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n```',
  createdAt,
  updatedAt,
});

const editedHumanReply = (
  author: string,
  createdAt: Date,
  updatedAt: Date,
): Comment => ({
  author,
  content: 'Please proceed as planned.',
  createdAt,
  updatedAt,
});

const machineGeneratedByTrustedAuthor = (updatedAt: Date): Comment => ({
  author: 'test-user',
  content: 'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT',
  createdAt: updatedAt,
  updatedAt,
});

const reportWithFlagTrueFromAgent = (
  agentName: string,
  updatedAt: Date,
): Comment => ({
  author: 'test-user',
  content: `From: :robot: ${agentName} (model)\n\`\`\`json\n{"needOwnerConfirmationOrApproval": true, "nextStep": null}\n\`\`\``,
  createdAt: updatedAt,
  updatedAt,
});

const reportWithoutFlagFromAgent = (
  agentName: string,
  updatedAt: Date,
): Comment => ({
  author: 'test-user',
  content: `From: :robot: ${agentName} (model)\n\`\`\`json\n{"nextStep": null}\n\`\`\``,
  createdAt: updatedAt,
  updatedAt,
});

const reactivationTriggerBody =
  'Reactivation trigger fields have been set:\n- Depended Issue URL: not set\n- Next Action Date: 2026-12-09\n- Next Action Hour: 0\nMoved to Awaiting Owner because an owner decision is pending.';

const notificationFromAuthor = (
  author: string,
  content: string,
  updatedAt: Date,
): Comment => ({
  author,
  content,
  createdAt: updatedAt,
  updatedAt,
});

const elapsedOnlyConsoleComment = (updatedAt: Date): Comment => ({
  author: 'test-user',
  content:
    'コンソールで開いてから 3分12秒 で「OK」を押しました<!-- tdpm-console-elapsed-time -->',
  createdAt: updatedAt,
  updatedAt,
});

describe('issueHasUnansweredOwnerConfirmationRequest', () => {
  it('returns the expected boolean for every combination of last-report content and reply timing', () => {
    const cases: {
      description: string;
      comments: Comment[];
      expected: boolean;
    }[] = [
      {
        description: 'no comments at all (P=none, R=no-reply-at-all)',
        comments: [],
        expected: false,
      },
      {
        description:
          'only a human reply with no report anywhere (P=none, R=reply-after-P)',
        comments: [humanReply('the-owner', at('2026-09-25T08:00:00Z'))],
        expected: false,
      },
      {
        description:
          'only an early human comment with no report anywhere (P=none, R=reply-only-before-P)',
        comments: [humanReply('the-owner', at('2026-09-25T07:00:00Z'))],
        expected: false,
      },
      {
        description:
          'a report without the flag and no reply (P=report-without-flag, R=no-reply-at-all)',
        comments: [reportWithoutFlag(at('2026-09-25T08:00:00Z'))],
        expected: false,
      },
      {
        description:
          'a report without the flag followed by a reply (P=report-without-flag, R=reply-after-P)',
        comments: [
          reportWithoutFlag(at('2026-09-25T08:00:00Z')),
          humanReply('the-owner', at('2026-09-25T09:00:00Z')),
        ],
        expected: false,
      },
      {
        description:
          'a report without the flag preceded by a reply (P=report-without-flag, R=reply-only-before-P)',
        comments: [
          humanReply('the-owner', at('2026-09-25T07:00:00Z')),
          reportWithoutFlag(at('2026-09-25T08:00:00Z')),
        ],
        expected: false,
      },
      {
        description:
          'a report with the flag true and no reply at all (P=report-with-flag-true, R=no-reply-at-all)',
        comments: [reportWithFlagTrue(at('2026-09-25T08:00:00Z'))],
        expected: true,
      },
      {
        description:
          'a report with the flag true followed by a human reply (P=report-with-flag-true, R=reply-after-P)',
        comments: [
          reportWithFlagTrue(at('2026-09-25T08:00:00Z')),
          humanReply('the-owner', at('2026-09-25T09:00:00Z')),
        ],
        expected: false,
      },
      {
        description:
          'a report with the flag true preceded only by a human reply, none after (P=report-with-flag-true, R=reply-only-before-P, regression guard)',
        comments: [
          humanReply('the-owner', at('2026-09-25T07:00:00Z')),
          reportWithFlagTrue(at('2026-09-25T08:00:00Z')),
        ],
        expected: true,
      },
      {
        description:
          'a machine-generated comment from a trusted author positioned before the flagged report, which does not make it answered',
        comments: [
          machineGeneratedByTrustedAuthor(at('2026-09-25T08:00:00Z')),
          reportWithFlagTrue(at('2026-09-25T09:00:00Z')),
        ],
        expected: true,
      },
      {
        description:
          'a reply updated at exactly the same instant as the report, positioned before the report, does not count as strictly later',
        comments: [
          humanReply('the-owner', at('2026-09-25T08:00:00Z')),
          reportWithFlagTrue(at('2026-09-25T08:00:00Z')),
        ],
        expected: true,
      },
      {
        description:
          'the predicate picks the last trusted agent report by array order, not by re-sorting by date',
        comments: [
          reportWithFlagTrue(at('2026-09-25T10:00:00Z')),
          reportWithoutFlag(at('2026-09-25T08:00:00Z')),
        ],
        expected: false,
      },
      {
        description:
          'a report from an untrusted author is ignored by the lookup, so no report exists',
        comments: [
          {
            author: 'stranger',
            content:
              'From: :robot: developer (model)\n```json\n{"needOwnerConfirmationOrApproval": true}\n```',
            createdAt: at('2026-09-25T08:00:00Z'),
            updatedAt: at('2026-09-25T08:00:00Z'),
          },
        ],
        expected: false,
      },
    ];

    cases.forEach(({ comments, expected }) => {
      expect(
        issueHasUnansweredOwnerConfirmationRequest(
          comments,
          trustTestUser,
          null,
        ),
      ).toBe(expected);
    });
  });

  it('keeps judging a human comment edited after the report as a reply and a human comment older than an edited report as no reply', () => {
    const cases: {
      description: string;
      comments: Comment[];
      expected: boolean;
    }[] = [
      {
        description:
          'a human comment created before the report but positioned after it, edited later, counts as a reply',
        comments: [
          reportWithFlagTrue(at('2026-09-25T08:00:00Z')),
          editedHumanReply(
            'the-owner',
            at('2026-09-25T07:00:00Z'),
            at('2026-09-25T09:00:00Z'),
          ),
        ],
        expected: false,
      },
      {
        description:
          'a human comment older than the creation of a later edited report does not count as a reply',
        comments: [
          humanReply('the-owner', at('2026-09-25T07:00:00Z')),
          editedReportWithFlagTrue(
            at('2026-09-25T08:00:00Z'),
            at('2026-09-25T09:00:00Z'),
          ),
        ],
        expected: true,
      },
      {
        description:
          'a human comment posted after both the creation and the edit of the report counts as a reply',
        comments: [
          editedReportWithFlagTrue(
            at('2026-09-25T07:00:00Z'),
            at('2026-09-25T08:00:00Z'),
          ),
          humanReply('the-owner', at('2026-09-25T09:00:00Z')),
        ],
        expected: false,
      },
    ];

    cases.forEach(({ comments, expected }) => {
      expect(
        issueHasUnansweredOwnerConfirmationRequest(
          comments,
          trustTestUser,
          null,
        ),
      ).toBe(expected);
    });
  });

  it('counts a human comment posted after the report was created as a reply even when the report was edited after that comment', () => {
    const cases: {
      description: string;
      comments: Comment[];
      expected: boolean;
    }[] = [
      {
        description:
          'the owner question from the trusted login sits between the creation and the edit of the report',
        comments: [
          editedReportWithFlagTrue(
            at('2026-10-02T08:40:52Z'),
            at('2026-10-03T06:25:32Z'),
          ),
          humanReply('test-user', at('2026-10-03T01:15:07Z')),
        ],
        expected: false,
      },
      {
        description:
          'a reply from an untrusted author sits between the creation and the edit of the report',
        comments: [
          editedReportWithFlagTrue(
            at('2026-10-02T08:40:52Z'),
            at('2026-10-03T06:25:32Z'),
          ),
          humanReply('the-owner', at('2026-10-03T01:15:07Z')),
        ],
        expected: false,
      },
    ];

    cases.forEach(({ comments, expected }) => {
      expect(
        issueHasUnansweredOwnerConfirmationRequest(
          comments,
          trustTestUser,
          null,
        ),
      ).toBe(expected);
    });
  });

  it('forwards agentFieldValue to the identity-filtered report selection', () => {
    const cases: {
      description: string;
      comments: Comment[];
      agentFieldValue: string | null;
      expected: boolean;
    }[] = [
      {
        description:
          'agentFieldValue null selects the only report regardless of its posting agent',
        comments: [
          reportWithFlagTrueFromAgent('developer', at('2026-09-25T08:00:00Z')),
        ],
        agentFieldValue: null,
        expected: true,
      },
      {
        description:
          "agentFieldValue matching the only report's posting agent still returns true",
        comments: [
          reportWithFlagTrueFromAgent('developer', at('2026-09-25T08:00:00Z')),
        ],
        agentFieldValue: 'developer',
        expected: true,
      },
      {
        description:
          "agentFieldValue not matching the only report's posting agent returns false",
        comments: [
          reportWithFlagTrueFromAgent(
            'pr-reviewer',
            at('2026-09-25T08:00:00Z'),
          ),
        ],
        agentFieldValue: 'developer',
        expected: false,
      },
      {
        description:
          'an earlier mismatching report without the flag does not hide the matching report that carries it',
        comments: [
          reportWithoutFlagFromAgent('pr-reviewer', at('2026-09-25T08:00:00Z')),
          reportWithFlagTrueFromAgent('developer', at('2026-09-25T09:00:00Z')),
        ],
        agentFieldValue: 'developer',
        expected: true,
      },
    ];

    cases.forEach(({ comments, agentFieldValue, expected }) => {
      expect(
        issueHasUnansweredOwnerConfirmationRequest(
          comments,
          trustTestUser,
          agentFieldValue,
        ),
      ).toBe(expected);
    });
  });

  it('returns true when the flagged agent report is the last comment in the array', () => {
    const comments: Comment[] = [
      reportWithoutFlagFromAgent('pr-reviewer', at('2026-09-25T07:00:00Z')),
      reportWithFlagTrueFromAgent('developer', at('2026-09-25T08:00:00Z')),
    ];

    expect(
      issueHasUnansweredOwnerConfirmationRequest(
        comments,
        trustTestUser,
        'developer',
      ),
    ).toBe(true);
  });

  it('returns false when a later ordinary report from another trusted agent follows the flagged report', () => {
    const comments: Comment[] = [
      reportWithFlagTrueFromAgent('developer', at('2026-09-25T08:00:00Z')),
      reportWithoutFlagFromAgent('pr-reviewer', at('2026-09-25T09:00:00Z')),
    ];

    expect(
      issueHasUnansweredOwnerConfirmationRequest(
        comments,
        trustTestUser,
        'developer',
      ),
    ).toBe(false);
  });

  it('returns false when a later machine-generated comment from a trusted author follows the flagged report', () => {
    const comments: Comment[] = [
      reportWithFlagTrueFromAgent('developer', at('2026-09-25T08:00:00Z')),
      machineGeneratedByTrustedAuthor(at('2026-09-25T09:00:00Z')),
    ];

    expect(
      issueHasUnansweredOwnerConfirmationRequest(
        comments,
        trustTestUser,
        'developer',
      ),
    ).toBe(false);
  });

  it('returns false when a later human reply follows the flagged report', () => {
    const comments: Comment[] = [
      reportWithFlagTrueFromAgent('developer', at('2026-09-25T08:00:00Z')),
      humanReply('the-owner', at('2026-09-25T09:00:00Z')),
    ];

    expect(
      issueHasUnansweredOwnerConfirmationRequest(
        comments,
        trustTestUser,
        'developer',
      ),
    ).toBe(false);
  });

  it('ignores an elapsed-only console comment after an owner-confirmation request', () => {
    const report = reportWithFlagTrue(at('2026-09-25T08:00:00Z'));
    const elapsedOnlyComment: Comment = {
      author: 'test-user',
      content:
        'コンソールで開いてから 3分12秒 で「OK」を押しました<!-- tdpm-console-elapsed-time -->',
      createdAt: at('2026-09-25T09:00:00Z'),
      updatedAt: at('2026-09-25T09:00:00Z'),
    };

    const withoutElapsed = issueHasUnansweredOwnerConfirmationRequest(
      [report],
      trustTestUser,
      null,
    );
    const withElapsed = issueHasUnansweredOwnerConfirmationRequest(
      [report, elapsedOnlyComment],
      trustTestUser,
      null,
    );

    expect(withElapsed).toBe(withoutElapsed);
    expect(withElapsed).toBe(true);
  });

  it('returns the expected boolean when TDPM notification comments surround the flagged report', () => {
    const report = reportWithFlagTrue(at('2026-09-25T08:00:00Z'));
    const trigger = (hour: number): Comment =>
      notificationFromAuthor(
        'test-user',
        reactivationTriggerBody,
        at(`2026-09-25T${hour}:00:00Z`),
      );
    const cases: {
      description: string;
      comments: Comment[];
      expected: boolean;
    }[] = [
      {
        description: 'notification before the flagged report and nothing after',
        comments: [
          notificationFromAuthor(
            'test-user',
            reactivationTriggerBody,
            at('2026-09-25T07:00:00Z'),
          ),
          report,
        ],
        expected: true,
      },
      {
        description: 'report without the flag followed by a trigger comment',
        comments: [reportWithoutFlag(at('2026-09-25T08:00:00Z')), trigger(9)],
        expected: false,
      },
      {
        description:
          'ordinary report of another trusted agent followed by a trigger comment',
        comments: [
          reportWithFlagTrueFromAgent('developer', at('2026-09-25T08:00:00Z')),
          reportWithoutFlagFromAgent('pr-reviewer', at('2026-09-25T09:00:00Z')),
          trigger(10),
        ],
        expected: false,
      },
      {
        description:
          'human reply after the flagged report and a trigger comment',
        comments: [
          report,
          trigger(9),
          humanReply('the-owner', at('2026-09-25T10:00:00Z')),
        ],
        expected: false,
      },
      {
        description:
          'non-trusted human reply that starts with the notification head',
        comments: [
          report,
          notificationFromAuthor(
            'the-owner',
            reactivationTriggerBody,
            at('2026-09-25T09:00:00Z'),
          ),
        ],
        expected: false,
      },
      {
        description: 'Auto Status Check comment after the flagged report',
        comments: [
          report,
          machineGeneratedByTrustedAuthor(at('2026-09-25T09:00:00Z')),
        ],
        expected: false,
      },
    ];

    cases.forEach(({ description, comments, expected }) => {
      expect({
        description,
        actual: issueHasUnansweredOwnerConfirmationRequest(
          comments,
          trustTestUser,
          null,
        ),
      }).toEqual({ description, actual: expected });
    });
  });

  it('returns true when the reactivation trigger comment follows the flagged report', () => {
    const comments: Comment[] = [
      reportWithFlagTrue(at('2026-09-25T08:00:00Z')),
      notificationFromAuthor(
        'test-user',
        reactivationTriggerBody,
        at('2026-09-25T09:00:00Z'),
      ),
    ];

    expect(
      issueHasUnansweredOwnerConfirmationRequest(comments, trustTestUser, null),
    ).toBe(true);
  });

  it('returns true when a TDPM dependency notification comment of any kind from the trusted author follows the flagged report', () => {
    const heads: string[] = [
      DEPENDED_ISSUE_URLS_COMMENT_HEAD,
      REACTIVATION_TRIGGER_COMMENT_HEAD,
      ALL_DEPENDED_CLOSED_CLEARED_COMMENT_HEAD,
      SOME_DEPENDED_CLOSED_REMOVED_COMMENT_HEAD,
      ALL_DEPENDED_ICEBOX_CLEARED_COMMENT_HEAD,
      SOME_DEPENDED_ICEBOX_REMOVED_COMMENT_HEAD,
      DEPENDENCY_REMOVED_COMMENT_HEAD,
      CIRCULAR_DEPENDENCY_REMOVED_COMMENT_HEAD,
      DEPENDED_ISSUE_URL_RESTORED_COMMENT_HEAD,
    ];
    const report = reportWithFlagTrue(at('2026-09-25T08:00:00Z'));

    const results = heads.map((head) => ({
      head,
      actual: issueHasUnansweredOwnerConfirmationRequest(
        [
          report,
          notificationFromAuthor(
            'test-user',
            `${head}\n- https://example.com/o/r/issues/1`,
            at('2026-09-25T09:00:00Z'),
          ),
        ],
        trustTestUser,
        null,
      ),
    }));

    expect(results).toEqual(heads.map((head) => ({ head, actual: true })));
  });

  it.each([
    {
      name: 'bulk owner ok approval record answers the flagged report',
      comments: [
        reportWithFlagTrue(at('2026-12-20T08:00:00Z')),
        notificationFromAuthor(
          'test-user',
          `${BULK_OWNER_OK_APPROVAL_COMMENT_HEAD} https://example.com/o/r/issues/1`,
          at('2026-12-20T09:00:00Z'),
        ),
      ],
      expected: false,
    },
    {
      name: 'a dependency notification alone does not answer the flagged report',
      comments: [
        reportWithFlagTrue(at('2026-12-20T08:00:00Z')),
        notificationFromAuthor(
          'test-user',
          `${DEPENDED_ISSUE_URLS_COMMENT_HEAD}\n- https://example.com/o/r/issues/1`,
          at('2026-12-20T09:00:00Z'),
        ),
      ],
      expected: true,
    },
    {
      name: 'a later dependency notification does not supersede the bulk approval record',
      comments: [
        reportWithFlagTrue(at('2026-12-20T08:00:00Z')),
        notificationFromAuthor(
          'test-user',
          `${BULK_OWNER_OK_APPROVAL_COMMENT_HEAD} https://example.com/o/r/issues/1`,
          at('2026-12-20T09:00:00Z'),
        ),
        notificationFromAuthor(
          'test-user',
          `${DEPENDED_ISSUE_URLS_COMMENT_HEAD}\n- https://example.com/o/r/issues/1`,
          at('2026-12-20T10:00:00Z'),
        ),
      ],
      expected: false,
    },
    {
      name: 'a later report without the flag still answers the flagged report after bulk approval',
      comments: [
        reportWithFlagTrue(at('2026-12-20T08:00:00Z')),
        notificationFromAuthor(
          'test-user',
          `${BULK_OWNER_OK_APPROVAL_COMMENT_HEAD} https://example.com/o/r/issues/1`,
          at('2026-12-20T09:00:00Z'),
        ),
        reportWithoutFlag(at('2026-12-20T10:00:00Z')),
      ],
      expected: false,
    },
  ])('handles $name', ({ comments, expected }) => {
    expect(
      issueHasUnansweredOwnerConfirmationRequest(comments, trustTestUser, null),
    ).toBe(expected);
  });

  it('returns true when several notification comments and an elapsed-only comment follow the flagged report', () => {
    const comments: Comment[] = [
      reportWithFlagTrue(at('2026-09-25T08:00:00Z')),
      notificationFromAuthor(
        'test-user',
        `${DEPENDED_ISSUE_URLS_COMMENT_HEAD}\n- https://example.com/o/r/issues/1`,
        at('2026-09-25T09:00:00Z'),
      ),
      elapsedOnlyConsoleComment(at('2026-09-25T09:30:00Z')),
      notificationFromAuthor(
        'test-user',
        reactivationTriggerBody,
        at('2026-09-25T10:00:00Z'),
      ),
      notificationFromAuthor(
        'test-user',
        `${DEPENDENCY_REMOVED_COMMENT_HEAD}\n- https://example.com/o/r/issues/1`,
        at('2026-09-25T11:00:00Z'),
      ),
    ];

    expect(
      issueHasUnansweredOwnerConfirmationRequest(comments, trustTestUser, null),
    ).toBe(true);
  });

  it('ignores machine-generated comments from the trusted author only when they follow the flagged report', () => {
    const machineGeneratedBodies: { description: string; content: string }[] = [
      {
        description: 'estimation field cleared comment',
        content: `Estimation${ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX}`,
      },
      {
        description: 'rate limit session end message',
        content: RATE_LIMIT_SESSION_END_MESSAGE,
      },
      {
        description: 'legacy dispatch repeated comment',
        content:
          'Next step agent dispatch repeated: developer\n\nDispatching it again.',
      },
    ];
    const cases = machineGeneratedBodies.flatMap(({ description, content }) => [
      { description, author: 'test-user', content, expected: true },
      {
        description: `${description} from a non-trusted author`,
        author: 'someone-else',
        content,
        expected: false,
      },
    ]);

    const results = cases.map(({ description, author, content }) => ({
      description,
      actual: issueHasUnansweredOwnerConfirmationRequest(
        [
          reportWithFlagTrue(at('2026-09-25T08:00:00Z')),
          notificationFromAuthor(author, content, at('2026-09-25T09:00:00Z')),
        ],
        trustTestUser,
        null,
      ),
    }));

    expect(results).toEqual(
      cases.map(({ description, expected }) => ({
        description,
        actual: expected,
      })),
    );
  });
});
