import { resolveDispatchRepetition } from './resolveDispatchRepetition';

const TEST_COMMENT_CREATED_AT = new Date('2024-01-01T00:00:00Z');

type TestComment = { author: string; content: string; createdAt: Date };

const reportWithBody = (
  agentName: string,
  body: string,
  author = 'bot',
): TestComment => ({
  author,
  content: `From: :robot: ${agentName} (model)

\`\`\`json
{}
\`\`\`

${body}`,
  createdAt: TEST_COMMENT_CREATED_AT,
});

const humanComment = (author: string): TestComment => ({
  author,
  content: 'Please carry on with the second option.',
  createdAt: TEST_COMMENT_CREATED_AT,
});

const repeatedReports = (
  reportCount: number,
  buildBody: (index: number) => string,
  agentName = 'analyst',
): TestComment[] =>
  Array.from({ length: reportCount }, (_, index) =>
    reportWithBody(agentName, buildBody(index)),
  );

const resultForComments = (
  comments: TestComment[],
): ReturnType<typeof resolveDispatchRepetition> =>
  resolveDispatchRepetition({
    dependedIssueUrls: [],
    agentFieldValue: 'analyst',
    comments,
    isTrustedAuthor: (author: string): boolean => author === 'bot',
    thresholdForAutoReject: 99,
    thresholdForDispatchLoop: 6,
    currentDispatchHasNoReportRejection: false,
  });

const WORDS = [
  'alpha',
  'bravo',
  'charlie',
  'delta',
  'echo',
  'foxtrot',
  'golf',
  'hotel',
  'india',
  'juliet',
  'kilo',
  'lima',
];

const plainBody = (): string =>
  'Waiting for the reviewer to confirm the release window.';

const urlBody = (): string =>
  'Checked https://example.com/runs/status and it is unchanged.';

const shortLinesBody = (): string => 'Ack.\nOK.';

const newUrlBody = (index: number): string =>
  `Result recorded.\nSee https://example.com/runs/${WORDS[index]}`;

const differentTextBody = (index: number): string =>
  `The ${WORDS[index]} stage has finished.`;

const tableRowBody = (index: number): string =>
  `| Stage | Status |\n|---|---|\n| ${WORDS[index]} stage | finished |`;

const digitsAndTimestampBody = (index: number): string =>
  `残り ${index + 1} 件の作業が残っています\nLast checked at 2026-12-26T0${index + 1}:06:38Z`;

describe('resolveDispatchRepetition advancing reports', () => {
  describe('reports that repeat earlier reports of the cycle', () => {
    type RepeatingRow = {
      name: string;
      buildBody: () => string;
      reportCount: number;
      escalates: boolean;
    };

    const repeatingRows: RepeatingRow[] = [
      {
        name: 'byte-identical bodies with no URL',
        buildBody: plainBody,
        reportCount: 6,
        escalates: false,
      },
      {
        name: 'byte-identical bodies with no URL',
        buildBody: plainBody,
        reportCount: 7,
        escalates: true,
      },
      {
        name: 'repeated URL and repeated lines',
        buildBody: urlBody,
        reportCount: 6,
        escalates: false,
      },
      {
        name: 'repeated URL and repeated lines',
        buildBody: urlBody,
        reportCount: 7,
        escalates: true,
      },
      {
        name: 'short lines only (normalized under 8 characters) with no URL has no key, so no report is advancing',
        buildBody: shortLinesBody,
        reportCount: 6,
        escalates: true,
      },
      {
        name: 'short lines only (normalized under 8 characters) with no URL has no key, so no report is advancing',
        buildBody: shortLinesBody,
        reportCount: 7,
        escalates: true,
      },
    ];

    it.each(repeatingRows)(
      '$name: $reportCount reports in one cycle escalate=$escalates',
      ({ buildBody, reportCount, escalates }) => {
        const result = resultForComments(
          repeatedReports(reportCount, buildBody),
        );

        if (escalates) {
          expect(result.type).toBe('escalateDispatchLoop');
        } else {
          expect(result.type).not.toBe('escalateDispatchLoop');
        }
      },
    );
  });

  describe('reports that keep introducing novel keys', () => {
    type NovelRow = {
      name: string;
      buildBody: (index: number) => string;
    };

    const novelRows: NovelRow[] = [
      {
        name: 'each report cites a brand-new URL with identical other text',
        buildBody: newUrlBody,
      },
      {
        name: 'each report has a body line different from every earlier line',
        buildBody: differentTextBody,
      },
      {
        name: 'each report is a markdown table that adds one new table row',
        buildBody: tableRowBody,
      },
    ];

    it.each(novelRows)('$name: 12 reports do not escalate', ({ buildBody }) => {
      const result = resultForComments(repeatedReports(12, buildBody));

      expect(result.type).not.toBe('escalateDispatchLoop');
    });
  });

  describe('cycle scoping', () => {
    it.each([
      { newCycleReportCount: 6, escalates: false },
      { newCycleReportCount: 7, escalates: true },
    ])(
      'a URL cited before a human comment is novel again: $newCycleReportCount reports after the human comment escalate=$escalates',
      ({ newCycleReportCount, escalates }) => {
        const result = resultForComments([
          ...repeatedReports(6, urlBody),
          humanComment('stranger'),
          ...repeatedReports(newCycleReportCount, urlBody),
        ]);

        if (escalates) {
          expect(result.type).toBe('escalateDispatchLoop');
        } else {
          expect(result.type).not.toBe('escalateDispatchLoop');
        }
      },
    );

    it('returns notRepeated when the cycle holds no report after the human comment', () => {
      expect(
        resultForComments([
          ...repeatedReports(6, plainBody),
          humanComment('stranger'),
        ]),
      ).toEqual({ type: 'notRepeated' });
    });
  });

  describe('normalization', () => {
    it.each([
      { reportCount: 6, escalates: false },
      { reportCount: 7, escalates: true },
    ])(
      'reports that differ only in a number or a timestamp are not novel: $reportCount reports escalate=$escalates',
      ({ reportCount, escalates }) => {
        const result = resultForComments(
          repeatedReports(reportCount, digitsAndTimestampBody),
        );

        if (escalates) {
          expect(result.type).toBe('escalateDispatchLoop');
        } else {
          expect(result.type).not.toBe('escalateDispatchLoop');
        }
      },
    );
  });

  describe('agent filtering', () => {
    it.each([
      { analystReportCount: 6, escalates: false },
      { analystReportCount: 7, escalates: true },
    ])(
      'a report from another agent is excluded from the count: $analystReportCount analyst reports escalate=$escalates',
      ({ analystReportCount, escalates }) => {
        const analystReports = repeatedReports(analystReportCount, plainBody);
        const result = resultForComments([
          analystReports[0],
          reportWithBody('reviewer', plainBody()),
          ...analystReports.slice(1),
        ]);

        if (escalates) {
          expect(result.type).toBe('escalateDispatchLoop');
        } else {
          expect(result.type).not.toBe('escalateDispatchLoop');
        }
      },
    );
  });
});
