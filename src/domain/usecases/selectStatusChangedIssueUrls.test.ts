import { selectStatusChangedIssueUrls } from './selectStatusChangedIssueUrls';

type SelectInput = Parameters<typeof selectStatusChangedIssueUrls>[0];
type CurrentIssue = SelectInput['issues'][number];
type StoredStatus = SelectInput['statusByIssueUrl'][string];

const urlOne = 'https://github.com/example-owner/example-repo/issues/1';
const urlTwo = 'https://github.com/example-owner/example-repo/issues/2';
const urlThree = 'https://github.com/example-owner/example-repo/issues/3';

const firstInstant = '2026-01-05T00:00:00.000Z';
const laterInstant = '2026-01-05T01:00:00.000Z';

const issueOf = (
  issueUrl: string,
  status: string,
  statusEnteredAt: string | null,
): CurrentIssue => ({ issueUrl, status, statusEnteredAt });

const storedOf = (
  status: string,
  statusEnteredAt: string | null,
): StoredStatus => ({ status, statusEnteredAt });

const cases: {
  name: string;
  issues: CurrentIssue[];
  statusByIssueUrl: SelectInput['statusByIssueUrl'];
  expectedIssueUrls: string[];
}[] = [
  {
    name: 'an issue with no stored entry is selected',
    issues: [issueOf(urlOne, 'Preparation', firstInstant)],
    statusByIssueUrl: {},
    expectedIssueUrls: [urlOne],
  },
  {
    name: 'an issue whose status and statusEnteredAt match its stored entry is not selected',
    issues: [issueOf(urlOne, 'Preparation', firstInstant)],
    statusByIssueUrl: { [urlOne]: storedOf('Preparation', firstInstant) },
    expectedIssueUrls: [],
  },
  {
    name: 'an issue whose status changed is selected',
    issues: [issueOf(urlOne, 'Awaiting Owner', firstInstant)],
    statusByIssueUrl: { [urlOne]: storedOf('Preparation', firstInstant) },
    expectedIssueUrls: [urlOne],
  },
  {
    name: 'an issue whose statusEnteredAt changed while its status stayed the same is selected',
    issues: [issueOf(urlOne, 'Preparation', laterInstant)],
    statusByIssueUrl: { [urlOne]: storedOf('Preparation', firstInstant) },
    expectedIssueUrls: [urlOne],
  },
  {
    name: 'a null statusEnteredAt on both sides is unchanged, so the issue is not selected',
    issues: [issueOf(urlOne, 'Done', null)],
    statusByIssueUrl: { [urlOne]: storedOf('Done', null) },
    expectedIssueUrls: [],
  },
  {
    name: 'a null stored statusEnteredAt against a timestamp is selected',
    issues: [issueOf(urlOne, 'Done', firstInstant)],
    statusByIssueUrl: { [urlOne]: storedOf('Done', null) },
    expectedIssueUrls: [urlOne],
  },
  {
    name: 'a stored timestamp against a null statusEnteredAt is selected',
    issues: [issueOf(urlOne, 'Done', null)],
    statusByIssueUrl: { [urlOne]: storedOf('Done', firstInstant) },
    expectedIssueUrls: [urlOne],
  },
  {
    name: 'a stored issue absent from the input is not selected',
    issues: [],
    statusByIssueUrl: { [urlOne]: storedOf('Preparation', firstInstant) },
    expectedIssueUrls: [],
  },
  {
    name: 'the selected urls keep the order of the input issues',
    issues: [
      issueOf(urlTwo, 'Awaiting Owner', laterInstant),
      issueOf(urlOne, 'Preparation', firstInstant),
      issueOf(urlThree, 'Preparation', firstInstant),
    ],
    statusByIssueUrl: {
      [urlOne]: storedOf('Preparation', firstInstant),
      [urlTwo]: storedOf('Preparation', firstInstant),
    },
    expectedIssueUrls: [urlTwo, urlThree],
  },
];

test('selectStatusChangedIssueUrls returns the urls of input issues that are new or changed in status or statusEnteredAt, in input order', () => {
  expect(
    cases.map((testCase) => ({
      name: testCase.name,
      selectedIssueUrls: selectStatusChangedIssueUrls({
        issues: testCase.issues,
        statusByIssueUrl: testCase.statusByIssueUrl,
      }),
    })),
  ).toEqual(
    cases.map((testCase) => ({
      name: testCase.name,
      selectedIssueUrls: testCase.expectedIssueUrls,
    })),
  );
});
