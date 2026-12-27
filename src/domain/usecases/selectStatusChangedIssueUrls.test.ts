import {
  type IssueStatusSnapshot,
  selectStatusChangedIssueUrls,
} from './selectStatusChangedIssueUrls';

const urlOne = 'https://github.com/example-owner/example-repo/issues/1';
const urlTwo = 'https://github.com/example-owner/example-repo/issues/2';
const urlThree = 'https://github.com/example-owner/example-repo/issues/3';

const firstInstant = new Date('2026-01-05T00:00:00Z');
const laterInstant = new Date('2026-01-05T01:00:00Z');

const snapshotOf = (
  url: string,
  status: string | null,
  statusEnteredAt?: Date | null,
): IssueStatusSnapshot => ({ url, status, statusEnteredAt });

const cases: {
  name: string;
  previousIssues: IssueStatusSnapshot[];
  currentIssues: IssueStatusSnapshot[];
  expectedUrls: string[];
}[] = [
  {
    name: 'an issue absent from the previous snapshot is selected',
    previousIssues: [],
    currentIssues: [snapshotOf(urlOne, 'Preparation', firstInstant)],
    expectedUrls: [urlOne],
  },
  {
    name: 'an issue with the same status and the same statusEnteredAt is not selected',
    previousIssues: [snapshotOf(urlOne, 'Preparation', firstInstant)],
    currentIssues: [snapshotOf(urlOne, 'Preparation', firstInstant)],
    expectedUrls: [],
  },
  {
    name: 'an issue whose status changed is selected',
    previousIssues: [snapshotOf(urlOne, 'Preparation', firstInstant)],
    currentIssues: [snapshotOf(urlOne, 'Awaiting Owner', firstInstant)],
    expectedUrls: [urlOne],
  },
  {
    name: 'an issue whose statusEnteredAt changed while its status stayed the same is selected',
    previousIssues: [snapshotOf(urlOne, 'Preparation', firstInstant)],
    currentIssues: [snapshotOf(urlOne, 'Preparation', laterInstant)],
    expectedUrls: [urlOne],
  },
  {
    name: 'equal statusEnteredAt instants held in different Date objects are not a change',
    previousIssues: [snapshotOf(urlOne, 'Preparation', new Date(firstInstant))],
    currentIssues: [snapshotOf(urlOne, 'Preparation', new Date(firstInstant))],
    expectedUrls: [],
  },
  {
    name: 'a missing and a null statusEnteredAt are the same, so the issue is not selected',
    previousIssues: [snapshotOf(urlOne, 'Done')],
    currentIssues: [snapshotOf(urlOne, 'Done', null)],
    expectedUrls: [],
  },
  {
    name: 'a null previous statusEnteredAt against a timestamp is selected',
    previousIssues: [snapshotOf(urlOne, 'Done', null)],
    currentIssues: [snapshotOf(urlOne, 'Done', firstInstant)],
    expectedUrls: [urlOne],
  },
  {
    name: 'a null status changing to a status is selected',
    previousIssues: [snapshotOf(urlOne, null, null)],
    currentIssues: [snapshotOf(urlOne, 'Done', null)],
    expectedUrls: [urlOne],
  },
  {
    name: 'an issue present only in the previous snapshot is not selected',
    previousIssues: [snapshotOf(urlOne, 'Preparation', firstInstant)],
    currentIssues: [],
    expectedUrls: [],
  },
  {
    name: 'the selected urls keep the order of the current snapshot',
    previousIssues: [
      snapshotOf(urlOne, 'Preparation', firstInstant),
      snapshotOf(urlTwo, 'Preparation', firstInstant),
    ],
    currentIssues: [
      snapshotOf(urlOne, 'Preparation', firstInstant),
      snapshotOf(urlTwo, 'Awaiting Owner', laterInstant),
      snapshotOf(urlThree, 'Preparation', firstInstant),
    ],
    expectedUrls: [urlTwo, urlThree],
  },
];

test('selectStatusChangedIssueUrls returns the urls of current issues that are new or changed in status or statusEnteredAt', () => {
  const results = cases.map((testCase) => ({
    name: testCase.name,
    urls: selectStatusChangedIssueUrls({
      previousIssues: testCase.previousIssues,
      currentIssues: testCase.currentIssues,
    }),
  }));
  expect(results).toEqual(
    cases.map((testCase) => ({
      name: testCase.name,
      urls: testCase.expectedUrls,
    })),
  );
});
