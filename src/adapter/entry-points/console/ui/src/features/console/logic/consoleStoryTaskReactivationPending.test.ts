import type { ConsoleListItem } from './types';
import { isConsoleStoryTaskReactivationPending } from './consoleStoryTaskReactivationPending';

const item: ConsoleListItem = {
  number: 8001,
  title: 'Reactivation task',
  url: 'https://github.com/demo/repo/issues/8001',
  repo: 'demo/repo',
  nameWithOwner: 'demo/repo',
  projectItemId: 'item-8001',
  itemId: 'item-8001',
  isPr: false,
  story: 'Reactivation story',
  status: 'Todo by human',
  agent: 'developer',
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-06-13T08:18:45.000Z',
  relatedOpenPullRequestUrls: [],
};

const now = new Date('2026-12-13T10:30:00.000Z');

describe('isConsoleStoryTaskReactivationPending', () => {
  it.each([
    {
      name: 'no triggers',
      changes: {},
      expected: false,
    },
    {
      name: 'depended issue URL',
      changes: { dependedIssueUrls: ['https://github.com/demo/repo/issues/5'] },
      expected: true,
    },
    {
      name: 'past date',
      changes: { nextActionDate: '2026-12-12T00:00:00.000Z' },
      expected: false,
    },
    {
      name: "today's date with past hour",
      changes: {
        nextActionDate: '2026-12-13T00:00:00.000Z',
        nextActionHour: 9,
      },
      expected: false,
    },
    {
      name: "today's date with arrived hour",
      changes: {
        nextActionDate: '2026-12-13T00:00:00.000Z',
        nextActionHour: 10,
      },
      expected: false,
    },
    {
      name: "today's date with future hour",
      changes: {
        nextActionDate: '2026-12-13T00:00:00.000Z',
        nextActionHour: 11,
      },
      expected: true,
    },
    {
      name: 'tomorrow date',
      changes: { nextActionDate: '2026-12-14T00:00:00.000Z' },
      expected: true,
    },
  ])('$name returns $expected', ({ changes, expected }) => {
    expect(
      isConsoleStoryTaskReactivationPending({ ...item, ...changes }, now),
    ).toBe(expected);
  });
});
