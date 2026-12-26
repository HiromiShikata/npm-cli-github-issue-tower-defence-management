import {
  DEFAULT_THRESHOLD_FOR_DISPATCH_LOOP,
  resolveDispatchRepetition,
} from './resolveDispatchRepetition';

type TestComment = { author: string; content: string; createdAt: Date };
type ExpectedResultType = 'escalateDispatchLoop' | 'notRepeated';
type Case = {
  name: string;
  comments: TestComment[];
  expectedResultType: ExpectedResultType;
};

const trustAll = (): boolean => true;
const BASE_TIME = new Date('2026-01-01T00:00:00Z');

const agentReport = (body: string, reportIndex: number): TestComment => ({
  author: 'bot',
  content: `From: :robot: worker (model)\n\nObserved at ${new Date(
    BASE_TIME.getTime() + reportIndex * 60_000,
  ).toISOString()}\n\n${body}\n\n\`\`\`json\n{}\n\`\`\``,
  createdAt: new Date(BASE_TIME.getTime() + reportIndex * 60_000),
});

const ownerComment: TestComment = {
  author: 'bot',
  content: 'Please continue with the current approach.',
  createdAt: BASE_TIME,
};

const reports = (bodies: string[]): TestComment[] =>
  bodies.map((body, reportIndex) => agentReport(body, reportIndex));

const resolve = (comments: TestComment[]) =>
  resolveDispatchRepetition({
    comments,
    isTrustedAuthor: trustAll,
    agentFieldValue: null,
    currentDispatchHasNoReportRejection: false,
    thresholdForAutoReject: 1_000_000,
    thresholdForDispatchLoop: DEFAULT_THRESHOLD_FOR_DISPATCH_LOOP,
    dependedIssueUrls: [],
    latestReopenedAt: null,
    sessionEndedWithoutCompletingTurn: false,
  });

const cases: Case[] = [
  {
    name: 'escalates at the six-report threshold with the existing dispatch-loop result type',
    comments: reports([
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
    ]),
    expectedResultType: 'escalateDispatchLoop',
  },
  {
    name: 'does not escalate before six counted non-advancing reports',
    comments: reports([
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
    ]),
    expectedResultType: 'notRepeated',
  },
  {
    name: 'does not escalate at six reports when the latest report adds a new URL',
    comments: reports([
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains. See https://example.test/progress,',
    ]),
    expectedResultType: 'notRepeated',
  },
  {
    name: 'does not escalate at six reports when the latest report adds two normalized lines',
    comments: reports([
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.\nA newly completed verification is recorded.\nThe resulting artifact is available.',
    ]),
    expectedResultType: 'notRepeated',
  },
  {
    name: 'escalates at six reports when an earlier report advanced and the latest report does not',
    comments: reports([
      'The same blocked state remains. See https://example.test/a,',
      'The same blocked state remains. See https://example.test/a,',
      'The same blocked state remains. See https://example.test/a,',
      'The same blocked state remains. See https://example.test/a,',
      'The same blocked state remains. See https://example.test/a,',
      'The same blocked state remains. See https://example.test/a,',
    ]),
    expectedResultType: 'escalateDispatchLoop',
  },
  {
    name: 'escalates at six reports when an earlier report added two new lines and the latest report repeats the earlier text',
    comments: reports([
      'First distinct observation.\nSecond distinct observation.',
      'First distinct observation.\nSecond distinct observation.',
      'First distinct observation.\nSecond distinct observation.',
      'First distinct observation.\nSecond distinct observation.',
      'First distinct observation.\nSecond distinct observation.',
      'First distinct observation.\nSecond distinct observation.',
    ]),
    expectedResultType: 'escalateDispatchLoop',
  },
  {
    name: 'does not escalate at six reports when the latest report advances after earlier repeats',
    comments: reports([
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains. See https://example.test/a,',
    ]),
    expectedResultType: 'notRepeated',
  },
  {
    name: 'escalates at six reports when a middle report advanced and the latest report does not',
    comments: reports([
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains. See https://example.test/b,',
      'The same blocked state remains.',
    ]),
    expectedResultType: 'escalateDispatchLoop',
  },
  {
    name: 'escalates when identical reports differ only by their timestamps',
    comments: reports([
      'The deployment remains blocked.',
      'The deployment remains blocked.',
      'The deployment remains blocked.',
      'The deployment remains blocked.',
      'The deployment remains blocked.',
      'The deployment remains blocked.',
    ]),
    expectedResultType: 'escalateDispatchLoop',
  },
  {
    name: 'treats exactly one new normalized line without a URL as non-advancing',
    comments: reports([
      'The same blocked state remains.\nThe baseline diagnostic is unchanged.',
      'The same blocked state remains.\nThe baseline diagnostic is unchanged.\nA single new observation is recorded.',
      'The same blocked state remains.\nThe baseline diagnostic is unchanged.\nA single new observation is recorded.',
      'The same blocked state remains.\nThe baseline diagnostic is unchanged.\nA single new observation is recorded.',
      'The same blocked state remains.\nThe baseline diagnostic is unchanged.\nA single new observation is recorded.',
      'The same blocked state remains.\nThe baseline diagnostic is unchanged.\nA single new observation is recorded.',
    ]),
    expectedResultType: 'escalateDispatchLoop',
  },
  {
    name: 'treats exactly two new normalized lines without a URL as advancing',
    comments: reports([
      'The same blocked state remains.',
      'The same blocked state remains.\nThe first new observation is recorded.\nThe second new observation is recorded.',
      'The same blocked state remains.\nThe first new observation is recorded.\nThe second new observation is recorded.',
      'The same blocked state remains.\nThe first new observation is recorded.\nThe second new observation is recorded.',
      'The same blocked state remains.\nThe first new observation is recorded.\nThe second new observation is recorded.',
      'The same blocked state remains.\nThe first new observation is recorded.\nThe second new observation is recorded.',
    ]),
    expectedResultType: 'notRepeated',
  },
  {
    name: 'treats one new URL as advancing even without a new normalized line',
    comments: reports([
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains.',
      'The same blocked state remains. https://example.test/new-result;',
    ]),
    expectedResultType: 'notRepeated',
  },
  {
    name: 'counts only reports after the latest trusted owner comment',
    comments: [
      ...reports([
        'The same blocked state remains.',
        'The same blocked state remains.',
        'The same blocked state remains.',
        'The same blocked state remains.',
        'The same blocked state remains.',
        'The same blocked state remains.',
      ]),
      ownerComment,
      ...reports([
        'The same blocked state remains.',
        'The same blocked state remains.',
        'The same blocked state remains.',
        'The same blocked state remains.',
        'The same blocked state remains.',
      ]),
    ],
    expectedResultType: 'notRepeated',
  },
];

describe('resolveDispatchRepetition advancing reports', () => {
  it.each(cases)('$name', ({ comments, expectedResultType }) => {
    expect(resolve(comments).type).toBe(expectedResultType);
  });
});
