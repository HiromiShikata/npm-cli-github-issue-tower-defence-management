import {
  countConsecutiveNoReportDispatches,
  DEFAULT_THRESHOLD_FOR_DISPATCH_LOOP,
  NO_REPORT_REDISPATCH_COUNT_PREFIX,
  resolveDispatchRepetition,
} from './resolveDispatchRepetition';

describe('resolveDispatchRepetition - reopened-event cycle reset (issue #2814)', () => {
  const trustAll = (): boolean => true;

  type TestComment = { author: string; content: string; createdAt: Date };

  const BASE_TIME = new Date('2026-01-01T00:00:00Z');
  const HOUR_MS = 60 * 60 * 1000;
  const hour = (n: number): Date => new Date(BASE_TIME.getTime() + n * HOUR_MS);

  const namedReport = (
    agentName: string,
    createdAt: Date,
    author = 'bot',
  ): TestComment => ({
    author,
    content: `From: :robot: ${agentName} (model)

\`\`\`json
{}
\`\`\`

Report body.`,
    createdAt,
  });

  const nullStepReport = (createdAt: Date, author = 'bot'): TestComment => ({
    author,
    content: `From: :robot: some-agent (model)

\`\`\`json
{ "nextStep": null }
\`\`\`

Report body.`,
    createdAt,
  });

  const humanComment = (createdAt: Date, author = 'bot'): TestComment => ({
    author,
    content: 'Please continue with the second option.',
    createdAt,
  });

  // The first report of a cycle is advancing (its lines are new), so it is
  // not part of the trailing non-advancing run; the reports after it are
  // identical and therefore non-advancing.
  const withFirstFinding = (comment: TestComment): TestComment => ({
    ...comment,
    content: `${comment.content}\n\nFirst finding: the blocker was located.`,
  });

  const developerReports = (count: number, startHour: number): TestComment[] =>
    Array.from({ length: count }, (_, index) =>
      namedReport('developer', hour(startHour + index)),
    );

  const nullStepReports = (count: number, startHour: number): TestComment[] =>
    Array.from({ length: count }, (_, index) =>
      nullStepReport(hour(startHour + index)),
    );

  type Case = {
    name: string;
    comments: TestComment[];
    agentFieldValue: string | null;
    latestReopenedAt: Date | null;
    expectEscalate: boolean;
  };

  const cases: Case[] = [
    {
      name: '1 advancing report then 6 identical reports, no assigned Agent field, no human comment, no reopen -> trailing run of 6 non-advancing reports -> escalate',
      comments: [
        withFirstFinding(namedReport('developer', hour(1))),
        ...developerReports(6, 2),
      ],
      agentFieldValue: null,
      latestReopenedAt: null,
      expectEscalate: true,
    },
    {
      name: 'human comment then 5 identical reports, no reopen -> trailing run of 4 non-advancing reports -> no escalation',
      comments: [humanComment(hour(0)), ...developerReports(5, 1)],
      agentFieldValue: null,
      latestReopenedAt: null,
      expectEscalate: false,
    },
    {
      name: 'human comment, reopen (no comment) right after it, then 5 identical reports -> only the reports after the reopen form the run -> trailing run of 4 non-advancing reports -> no escalation',
      comments: [humanComment(hour(0)), ...developerReports(5, 1)],
      agentFieldValue: null,
      latestReopenedAt: new Date(hour(0).getTime() + 30 * 60 * 1000),
      expectEscalate: false,
    },
    {
      name: 'human comment, reopen (no comment) right after it, then 1 advancing report and 6 identical reports -> trailing run of 6 non-advancing reports -> escalate',
      comments: [
        humanComment(hour(0)),
        withFirstFinding(namedReport('developer', hour(1))),
        ...developerReports(6, 2),
      ],
      agentFieldValue: null,
      latestReopenedAt: new Date(hour(0).getTime() + 30 * 60 * 1000),
      expectEscalate: true,
    },
    {
      name: '6 identical reports with a reopen (no comment) after the 3rd -> only the 3 reports after the reopen form the run -> trailing run of 2 non-advancing reports -> no escalation (this is exactly the bug this issue reports)',
      comments: developerReports(6, 1),
      agentFieldValue: null,
      latestReopenedAt: new Date(hour(3).getTime() + 30 * 60 * 1000),
      expectEscalate: false,
    },
    {
      name: 'human comment -> 6 reports -> reopen (no comment) after the 6th (last) report -> zero reports after reopen -> no escalation',
      comments: [humanComment(hour(0)), ...developerReports(6, 1)],
      agentFieldValue: null,
      latestReopenedAt: new Date(hour(6).getTime() + 30 * 60 * 1000),
      expectEscalate: false,
    },
    {
      name: 'human comment, reopen (no comment) with a reopened timestamp BEFORE the human comment, then 1 advancing report and 6 identical reports -> human comment stays the boundary -> trailing run of 6 non-advancing reports -> escalate',
      comments: [
        humanComment(hour(0)),
        withFirstFinding(namedReport('developer', hour(1))),
        ...developerReports(6, 2),
      ],
      agentFieldValue: null,
      latestReopenedAt: new Date(hour(0).getTime() - 30 * 60 * 1000),
      expectEscalate: true,
    },
    {
      name: '1 advancing report then 6 identical reports with no assigned target, no reopen -> trailing run of 6 non-advancing reports -> escalate',
      comments: [
        withFirstFinding(nullStepReport(hour(1))),
        ...nullStepReports(6, 2),
      ],
      agentFieldValue: null,
      latestReopenedAt: null,
      expectEscalate: true,
    },
  ];

  it.each(cases)('$name', (testCase) => {
    const result = resolveDispatchRepetition({
      agentFieldValue: testCase.agentFieldValue,
      currentDispatchHasNoReportRejection: false,
      comments: testCase.comments,
      isTrustedAuthor: trustAll,
      thresholdForAutoReject: 99,
      thresholdForDispatchLoop: DEFAULT_THRESHOLD_FOR_DISPATCH_LOOP,
      dependedIssueUrls: [],
      latestReopenedAt: testCase.latestReopenedAt,
    });

    if (testCase.expectEscalate) {
      expect(result.type).toBe('escalateDispatchLoop');
    } else {
      expect(result.type).not.toBe('escalateDispatchLoop');
    }
  });

  describe('incident reproduction: repeated [agent report, comment-less reopen] cycles', () => {
    it('does not escalate when 5 report+reopen cycles are followed by a single new report after the last reopen', () => {
      const comments = nullStepReports(6, 1);
      const latestReopenedAt = new Date(hour(5).getTime() + 30 * 60 * 1000);

      const result = resolveDispatchRepetition({
        agentFieldValue: null,
        currentDispatchHasNoReportRejection: false,
        comments,
        isTrustedAuthor: trustAll,
        thresholdForAutoReject: 99,
        thresholdForDispatchLoop: DEFAULT_THRESHOLD_FOR_DISPATCH_LOOP,
        dependedIssueUrls: [],
        latestReopenedAt,
      });

      expect(result.type).not.toBe('escalateDispatchLoop');
    });
  });

  describe('countConsecutiveNoReportDispatches reopened-event boundary, verified directly on the exported function', () => {
    const noReportAgainComment = (
      n: number,
      threshold: number,
      createdAt: Date,
      author = 'bot',
    ): TestComment => ({
      author,
      content: `${NO_REPORT_REDISPATCH_COUNT_PREFIX}${n}/${threshold}\n\nNo completion comment was posted.`,
      createdAt,
    });

    it('counts only the NO_REPORT_AGAIN comments after the reopened event, not the ones before it', () => {
      const comments = [
        noReportAgainComment(1, 3, hour(1)),
        noReportAgainComment(2, 3, hour(2)),
        noReportAgainComment(3, 3, hour(3)),
      ];

      const withoutReopen = countConsecutiveNoReportDispatches({
        comments,
        isTrustedAuthor: trustAll,
        latestReopenedAt: null,
        agentFieldValue: 'developer',
      });
      expect(withoutReopen).toBe(3);

      const withReopenBetweenFirstAndSecond =
        countConsecutiveNoReportDispatches({
          comments,
          isTrustedAuthor: trustAll,
          latestReopenedAt: new Date(hour(1).getTime() + 30 * 60 * 1000),
          agentFieldValue: 'developer',
        });
      expect(withReopenBetweenFirstAndSecond).toBe(2);
    });
  });
});
