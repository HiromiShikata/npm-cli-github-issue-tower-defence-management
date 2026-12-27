import {
  DISPATCH_LOOP_ESCALATION_PHRASE,
  resolveDispatchRepetition,
} from './resolveDispatchRepetition';

type TestComment = { author: string; content: string; createdAt: Date };
type ExpectedResultType =
  'dispatchAgain' | 'escalateDispatchLoop' | 'notRepeated';
type Case = {
  name: string;
  comments: TestComment[];
  dependedIssueUrls?: string[];
  agentFieldValue?: string | null;
  currentDispatchHasNoReportRejection?: boolean;
  expectedResultType: ExpectedResultType;
  expectedComment?: {
    contains: string[];
    notContains: string[];
  };
};

const trustAll = (): boolean => true;
const BASE_TIME = new Date('2026-01-01T00:00:00Z');

const agentReport = (
  reportIndex: number,
  agentName = 'worker',
): TestComment => ({
  author: 'bot',
  content: `From: :robot: ${agentName} (model)\n\nProgress ${reportIndex}\nhttps://example.test/progress-${reportIndex}\n\n\`\`\`json\n{}\n\`\`\``,
  createdAt: new Date(BASE_TIME.getTime() + reportIndex * 60_000),
});

const reports = (
  count: number,
  startingIndex = 0,
  agentName = 'worker',
): TestComment[] =>
  Array.from({ length: count }, (_, index) =>
    agentReport(startingIndex + index, agentName),
  );

const humanComment = (commentIndex: number): TestComment => ({
  author: 'human',
  content: 'Please continue with the current approach.',
  createdAt: new Date(BASE_TIME.getTime() + commentIndex * 60_000),
});

const resolve = (
  comments: TestComment[],
  options: Pick<
    Case,
    | 'dependedIssueUrls'
    | 'agentFieldValue'
    | 'currentDispatchHasNoReportRejection'
  > = {},
) =>
  resolveDispatchRepetition({
    comments,
    isTrustedAuthor: trustAll,
    agentFieldValue: options.agentFieldValue ?? null,
    currentDispatchHasNoReportRejection:
      options.currentDispatchHasNoReportRejection ?? false,
    thresholdForAutoReject: 1_000_000,
    thresholdForDispatchLoop: 6,
    dependedIssueUrls: options.dependedIssueUrls ?? [],
    latestReopenedAt: null,
    sessionEndedWithoutCompletingTurn: false,
  });

const cases: Case[] = [
  {
    name: 'does not escalate after 53 advancing reports',
    comments: reports(53),
    expectedResultType: 'notRepeated',
  },
  {
    name: 'escalates after 54 advancing reports',
    comments: reports(54),
    expectedResultType: 'escalateDispatchLoop',
    expectedComment: {
      contains: [
        'Auto Status Check: DISPATCH_LOOP_ESCALATED ',
        '54 times since the last human comment',
        DISPATCH_LOOP_ESCALATION_PHRASE,
      ],
      notContains: ['without advancing'],
    },
  },
  {
    name: 'resets the advancing report count after a human comment',
    comments: [...reports(54), humanComment(54), ...reports(53, 55)],
    expectedResultType: 'notRepeated',
  },
  {
    name: 'does not escalate when depended issues exist',
    comments: reports(54),
    dependedIssueUrls: ['https://example.test/dependency'],
    expectedResultType: 'notRepeated',
  },
  {
    name: 'does not escalate for a self-referencing agent',
    comments: reports(54, 0, 'developer'),
    agentFieldValue: 'developer',
    currentDispatchHasNoReportRejection: true,
    expectedResultType: 'dispatchAgain',
  },
];

describe('resolveDispatchRepetition report ceiling', () => {
  it.each(cases)(
    '$name',
    ({
      comments,
      dependedIssueUrls,
      agentFieldValue,
      currentDispatchHasNoReportRejection,
      expectedResultType,
      expectedComment,
    }) => {
      const result = resolve(comments, {
        dependedIssueUrls,
        agentFieldValue,
        currentDispatchHasNoReportRejection,
      });

      expect(result.type).toBe(expectedResultType);
      if (expectedComment && result.type === 'escalateDispatchLoop') {
        for (const text of expectedComment.contains) {
          expect(result.comment).toContain(text);
        }
        for (const text of expectedComment.notContains) {
          expect(result.comment).not.toContain(text);
        }
      }
    },
  );
});
