import {
  API_ERROR_TOKEN_FINGERPRINT_LINE_HEAD,
  apiErrorTokenFingerprintOf,
  countConsecutiveDispatchFailures,
  failureCycleBoundaryAt,
  failureMarkerKindOf,
  isFailedPreparationTransitionComment,
  lastDispatchEndTokenFingerprintOf,
  nextDispatchFailureOf,
} from './countConsecutiveDispatchFailures';
import { NO_REPORT_REDISPATCH_COUNT_PREFIX } from './resolveDispatchRepetition';
import { SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE } from './autoStatusCheckComments';

type TestComment = { author: string; content: string; createdAt: Date };

const BOT = 'umino-bot';
const OWNER = 'HiromiShikata';
const isTrustedAuthor = (author: string): boolean => author === BOT;

const at = (minute: number): Date =>
  new Date(Date.UTC(2026, 11, 29, 0, minute));

const comment = (
  minute: number,
  author: string,
  content: string,
): TestComment => ({ author, content, createdAt: at(minute) });

const progressReport = (minute: number): TestComment =>
  comment(
    minute,
    BOT,
    'From: :robot: developer (claude-test)\n\n```json\n{"status":"progress"}\n```',
  );

const rejected = (
  minute: number,
  detail = 'ANY_CI_JOB_FAILED_OR_IN_PROGRESS: https://github.com/o/r/pull/1',
): TestComment =>
  comment(minute, BOT, `Auto Status Check: REJECTED\n- ${detail}`);

const noReportAgain = (minute: number, count: number): TestComment =>
  comment(
    minute,
    BOT,
    `${NO_REPORT_REDISPATCH_COUNT_PREFIX}${count}/3\n\nNo completion comment was posted.`,
  );

const interrupted = (minute: number): TestComment =>
  comment(minute, BOT, SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE);

const failedTransition = (minute: number): TestComment =>
  comment(
    minute,
    BOT,
    'Auto Status Check: REJECTED\n- NO_REPORT_FROM_AGENT_BOT\n\nSession ended without a completion comment for 3 consecutive dispatches. Moved to Failed Preparation.',
  );

const ownerComment = (minute: number): TestComment =>
  comment(minute, OWNER, 'Please continue with the remaining work.');

const countOf = (
  comments: TestComment[],
  latestReopenedAt: Date | null = null,
): number =>
  countConsecutiveDispatchFailures({
    comments,
    isTrustedAuthor,
    latestReopenedAt,
  });

describe('countConsecutiveDispatchFailures', () => {
  it.each([
    {
      name: 'no comments',
      comments: [],
      expected: 0,
    },
    {
      name: 'one no-report failure',
      comments: [noReportAgain(1, 1)],
      expected: 1,
    },
    {
      name: 'a signal-terminated worker counts as a failure',
      comments: [interrupted(1)],
      expected: 1,
    },
    {
      name: 'a rejected report counts as a failure',
      comments: [progressReport(1), rejected(2)],
      expected: 1,
    },
    {
      name: 'consecutive failures of different kinds add up',
      comments: [
        noReportAgain(1, 1),
        interrupted(2),
        rejected(3, 'ORPHANED_PREPARATION'),
      ],
      expected: 2,
    },
    {
      name: 'an accepted progress report resets the count',
      comments: [
        noReportAgain(1, 1),
        interrupted(2),
        progressReport(3),
        interrupted(4),
      ],
      expected: 1,
    },
    {
      name: 'regression guard: repeated accepted progress reports keep interrupted failures at one',
      comments: [
        progressReport(1),
        interrupted(2),
        progressReport(3),
        interrupted(4),
        progressReport(5),
        interrupted(6),
      ],
      expected: 1,
    },
    {
      name: 'a rejected progress report does not reset the count',
      comments: [noReportAgain(1, 1), progressReport(2), rejected(3)],
      expected: 2,
    },
    {
      name: 'an owner comment resets the count',
      comments: [
        noReportAgain(1, 1),
        interrupted(2),
        ownerComment(3),
        interrupted(4),
      ],
      expected: 1,
    },
    {
      name: 'a Failed Preparation transition resets the count',
      comments: [noReportAgain(1, 1), failedTransition(2), interrupted(3)],
      expected: 1,
    },
    {
      name: 'a console-prefixed transition comment resets the count',
      comments: [
        noReportAgain(1, 1),
        comment(
          2,
          BOT,
          'Preparation moved to Failed Preparation after reaching the consecutive failure threshold.\nSession stop reason: x\n\n{"openedToActionMs":1,"action":"x"}<!-- tdpm-console-elapsed-time -->',
        ),
        interrupted(3),
      ],
      expected: 1,
    },
    {
      name: 'a dispatch that left an interrupted comment and an orphaned rejection counts once',
      comments: [interrupted(1), rejected(5, 'ORPHANED_PREPARATION')],
      expected: 1,
    },
    {
      name: 'a dispatch that left a no-report comment and a no-report rejection counts once',
      comments: [noReportAgain(1, 2), rejected(5, 'NO_REPORT_FROM_AGENT_BOT')],
      expected: 1,
    },
    {
      name: 'an orphaned rejection after a progress report is one failure of the next dispatch',
      comments: [
        interrupted(1),
        progressReport(2),
        rejected(3, 'ORPHANED_PREPARATION'),
      ],
      expected: 1,
    },
    {
      name: 'a progress report followed by an interrupted end, an orphaned rejection and a no-report end counts two',
      comments: [
        noReportAgain(1, 1),
        progressReport(2),
        interrupted(3),
        rejected(4, 'ORPHANED_PREPARATION'),
        noReportAgain(5, 2),
      ],
      expected: 2,
    },
    {
      name: 'a no-report rejection after a progress report does not reject the report',
      comments: [
        noReportAgain(1, 1),
        progressReport(2),
        rejected(3, 'NO_REPORT_FROM_AGENT_BOT'),
      ],
      expected: 1,
    },
    {
      name: 'a content reason among several reasons still rejects the report',
      comments: [
        noReportAgain(1, 1),
        progressReport(2),
        comment(
          3,
          BOT,
          'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION\n- ANY_CI_JOB_FAILED_OR_IN_PROGRESS: https://github.com/o/r/pull/1',
        ),
      ],
      expected: 2,
    },
    {
      name: 'two rejections in a row are two failures',
      comments: [rejected(1), rejected(2)],
      expected: 2,
    },
    {
      name: 'comments from untrusted authors are ignored',
      comments: [
        comment(1, 'someone', SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE),
      ],
      expected: 0,
    },
  ])('$name', ({ comments, expected }) => {
    expect(countOf(comments)).toBe(expected);
  });

  it('starts the count after the reopen event', () => {
    const comments = [noReportAgain(1, 1), interrupted(2), interrupted(5)];
    expect(countOf(comments, at(3))).toBe(1);
  });
});

describe('nextDispatchFailureOf', () => {
  it.each([
    {
      name: 'a new no-report failure adds one',
      comments: [interrupted(1)],
      kind: 'noReport' as const,
      expected: { count: 2, mergedIntoPrevious: false },
    },
    {
      name: 'a rejection right after a precursor of the same dispatch is not added again',
      comments: [interrupted(1)],
      kind: 'rejected' as const,
      expected: { count: 1, mergedIntoPrevious: true },
    },
    {
      name: 'a rejection right after a no-report comment of the same dispatch is not added again',
      comments: [noReportAgain(1, 1)],
      kind: 'rejected' as const,
      expected: { count: 1, mergedIntoPrevious: true },
    },
    {
      name: 'a rejection after a rejection is added',
      comments: [rejected(1)],
      kind: 'rejected' as const,
      expected: { count: 2, mergedIntoPrevious: false },
    },
    {
      name: 'a rejection after a progress report starts a new count',
      comments: [interrupted(1), progressReport(2)],
      kind: 'rejected' as const,
      expected: { count: 1, mergedIntoPrevious: false },
    },
    {
      name: 'an interrupted dispatch after a rejection is added',
      comments: [rejected(1)],
      kind: 'interrupted' as const,
      expected: { count: 2, mergedIntoPrevious: false },
    },
  ])('$name', ({ comments, kind, expected }) => {
    expect(
      nextDispatchFailureOf(
        { comments, isTrustedAuthor, latestReopenedAt: null },
        kind,
      ),
    ).toEqual(expected);
  });
});

describe('failureMarkerKindOf', () => {
  it.each([
    {
      content: SESSION_INTERRUPTED_BEFORE_COMPLETION_MESSAGE,
      expected: 'interrupted',
    },
    {
      content: `${NO_REPORT_REDISPATCH_COUNT_PREFIX}1/3`,
      expected: 'noReport',
    },
    {
      content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
      expected: 'rejected',
    },
    { content: 'Auto Status Check: DISPATCH_AGAIN x\n\nagain', expected: null },
    { content: 'Auto Status Check: APPROVED', expected: null },
  ])('classifies $content', ({ content, expected }) => {
    expect(failureMarkerKindOf(content)).toBe(expected);
  });
});

describe('isFailedPreparationTransitionComment', () => {
  it.each([
    {
      content: 'Failed to pass the check automatically for 3 times',
      expected: true,
    },
    {
      content:
        'Auto Status Check: REJECTED\n- X\n\nMoved to Failed Preparation.',
      expected: true,
    },
    {
      content:
        'Preparation moved to Failed Preparation after reaching the consecutive failure threshold.\nSession stop reason: x',
      expected: true,
    },
    {
      content: 'Auto Status Check: SILENT_REDISPATCH_ESCALATED x\n\nmore',
      expected: true,
    },
    {
      content: 'Auto Status Check: REPORTING_LOOP_ESCALATED x',
      expected: true,
    },
    { content: 'Auto Status Check: DISPATCH_LOOP_ESCALATED x', expected: true },
    { content: 'Workflow error: something broke', expected: true },
    {
      content:
        'Preparation reached the consecutive failure threshold; kept in Awaiting Workspace because a reactivation trigger is set.',
      expected: false,
    },
    {
      content: 'Auto Status Check: REJECTED\n- ORPHANED_PREPARATION',
      expected: false,
    },
  ])('$content', ({ content, expected }) => {
    expect(isFailedPreparationTransitionComment(content)).toBe(expected);
  });
});

describe('API error token fingerprint line', () => {
  const fingerprint = '0123456789abcdef';

  it('reads the fingerprint back from a dispatch-end comment', () => {
    const body = `${NO_REPORT_REDISPATCH_COUNT_PREFIX}1/3\n\nNo completion comment was posted.\n\n${API_ERROR_TOKEN_FINGERPRINT_LINE_HEAD}${fingerprint}`;
    expect(apiErrorTokenFingerprintOf(body)).toBe(fingerprint);
  });

  it('returns null when the comment carries no fingerprint line', () => {
    expect(
      apiErrorTokenFingerprintOf(`${NO_REPORT_REDISPATCH_COUNT_PREFIX}1/3`),
    ).toBeNull();
  });

  it('returns null for a malformed fingerprint', () => {
    expect(
      apiErrorTokenFingerprintOf(`${API_ERROR_TOKEN_FINGERPRINT_LINE_HEAD}XYZ`),
    ).toBeNull();
  });

  it.each([
    {
      name: 'the latest dispatch end carries the failed token',
      comments: [
        progressReport(1),
        comment(
          2,
          BOT,
          `${NO_REPORT_REDISPATCH_COUNT_PREFIX}1/3\n\n${API_ERROR_TOKEN_FINGERPRINT_LINE_HEAD}${fingerprint}`,
        ),
      ],
      expected: fingerprint,
    },
    {
      name: 'a later dispatch end without the line clears the failed token',
      comments: [
        comment(
          2,
          BOT,
          `${NO_REPORT_REDISPATCH_COUNT_PREFIX}1/3\n\n${API_ERROR_TOKEN_FINGERPRINT_LINE_HEAD}${fingerprint}`,
        ),
        interrupted(3),
      ],
      expected: null,
    },
    {
      name: 'a progress report after the failed dispatch clears the failed token',
      comments: [
        comment(
          2,
          BOT,
          `${NO_REPORT_REDISPATCH_COUNT_PREFIX}1/3\n\n${API_ERROR_TOKEN_FINGERPRINT_LINE_HEAD}${fingerprint}`,
        ),
        progressReport(3),
      ],
      expected: null,
    },
    {
      name: 'an owner comment after the failed dispatch keeps the failed token',
      comments: [
        comment(
          2,
          BOT,
          `${NO_REPORT_REDISPATCH_COUNT_PREFIX}1/3\n\n${API_ERROR_TOKEN_FINGERPRINT_LINE_HEAD}${fingerprint}`,
        ),
        ownerComment(3),
      ],
      expected: fingerprint,
    },
    {
      name: 'no dispatch end at all gives no failed token',
      comments: [ownerComment(1)],
      expected: null,
    },
    {
      name: 'a Failed Preparation transition that carries the failed token is read as the latest mark',
      comments: [
        progressReport(1),
        comment(
          2,
          BOT,
          `Preparation moved to Failed Preparation after reaching the consecutive failure threshold.\n\n${API_ERROR_TOKEN_FINGERPRINT_LINE_HEAD}${fingerprint}`,
        ),
      ],
      expected: fingerprint,
    },
    {
      name: 'an agent report after a transition that carried the failed token clears it',
      comments: [
        comment(
          2,
          BOT,
          `Preparation moved to Failed Preparation after reaching the consecutive failure threshold.\n\n${API_ERROR_TOKEN_FINGERPRINT_LINE_HEAD}${fingerprint}`,
        ),
        progressReport(3),
      ],
      expected: null,
    },
  ])('$name', ({ comments, expected }) => {
    expect(lastDispatchEndTokenFingerprintOf(comments)).toBe(expected);
  });
});

describe('failureCycleBoundaryAt', () => {
  const trustedForBoundary = (author: string): boolean =>
    author === BOT || author === OWNER;
  const consoleSetStatus = (minute: number, value: string): TestComment =>
    comment(
      minute,
      OWNER,
      `{"openedToActionMs":142,"action":"set_status","value":"${value}"}<!-- tdpm-console-elapsed-time -->\n<!-- tdpm-operation: 00000000-0000-4000-8000-000000000000 -->`,
    );

  it('starts a new failure cycle at a console return to Awaiting Workspace that follows a Failed Preparation move', () => {
    const boundary = failureCycleBoundaryAt({
      comments: [
        failedTransition(0),
        consoleSetStatus(10, 'Awaiting Workspace'),
      ],
      isTrustedAuthor: trustedForBoundary,
      latestReopenedAt: null,
    });
    expect(boundary).toEqual(at(10));
  });

  it('does not start a new cycle at a console change to a status other than Awaiting Workspace', () => {
    const boundary = failureCycleBoundaryAt({
      comments: [failedTransition(0), consoleSetStatus(10, 'Preparation')],
      isTrustedAuthor: trustedForBoundary,
      latestReopenedAt: null,
    });
    expect(boundary).toEqual(at(0));
  });
});
