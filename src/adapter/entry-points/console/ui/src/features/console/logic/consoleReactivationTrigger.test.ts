import {
  formatDependedIssueUrlsText,
  formatNextActionHourLabel,
  formatReactivationTriggerSavedMessage,
  isReactivationTriggerChanged,
  parseDependedIssueUrlsText,
  type ReactivationTriggerValue,
  reactivationTriggerSaveSteps,
} from './consoleReactivationTrigger';

const savedTrigger: ReactivationTriggerValue = {
  dependedIssueUrls: ['https://github.com/owner/repo/issues/10'],
  nextActionDate: '2026-12-14',
  nextActionHour: 1,
};

describe('reactivationTriggerSaveSteps', () => {
  it.each([
    {
      name: 'no field changed',
      draft: savedTrigger,
      expectedTypes: [],
    },
    {
      name: 'only the depended issue URLs changed',
      draft: { ...savedTrigger, dependedIssueUrls: [] },
      expectedTypes: ['depended_issue_urls'],
    },
    {
      name: 'only the date cleared',
      draft: { ...savedTrigger, nextActionDate: null },
      expectedTypes: ['next_action_date'],
    },
    {
      name: 'only the hour changed',
      draft: { ...savedTrigger, nextActionHour: 2 },
      expectedTypes: ['next_action_hour'],
    },
    {
      name: 'all three cleared, in depended, date, hour order',
      draft: {
        dependedIssueUrls: [],
        nextActionDate: null,
        nextActionHour: null,
      },
      expectedTypes: [
        'depended_issue_urls',
        'next_action_date',
        'next_action_hour',
      ],
    },
  ])('emits the changed steps for $name', ({ draft, expectedTypes }) => {
    expect(
      reactivationTriggerSaveSteps(savedTrigger, draft).map(
        (step) => step.type,
      ),
    ).toEqual(expectedTypes);
  });
});

describe('consoleReactivationTrigger', () => {
  it.each([
    { text: '', expected: [] },
    {
      text: ' https://github.com/owner/repo/issues/1, , https://github.com/owner/repo/issues/2 ',
      expected: [
        'https://github.com/owner/repo/issues/1',
        'https://github.com/owner/repo/issues/2',
      ],
    },
    {
      text: 'https://github.com/o/r/issues/1\nhttps://github.com/o/r/issues/2',
      expected: [
        'https://github.com/o/r/issues/1',
        'https://github.com/o/r/issues/2',
      ],
    },
    {
      text: 'https://github.com/o/r/issues/1,\n https://github.com/o/r/issues/2',
      expected: [
        'https://github.com/o/r/issues/1',
        'https://github.com/o/r/issues/2',
      ],
    },
    { text: 'first,second,third', expected: ['first', 'second', 'third'] },
  ])('parses depended issue URL text: $text', ({ text, expected }) => {
    expect(parseDependedIssueUrlsText(text)).toEqual(expected);
  });

  it.each([
    { urls: [], expected: '' },
    { urls: ['first'], expected: 'first' },
    { urls: ['first', 'second'], expected: 'first,second' },
  ])('formats depended issue URLs: $expected', ({ urls, expected }) => {
    expect(formatDependedIssueUrlsText(urls)).toBe(expected);
  });

  it.each([
    { hour: 0, expected: '00:00' },
    { hour: 9, expected: '09:00' },
    { hour: 23, expected: '23:00' },
  ])('formats next action hour $hour', ({ hour, expected }) => {
    expect(formatNextActionHourLabel(hour)).toBe(expected);
  });

  it.each([
    {
      current: {
        dependedIssueUrls: [],
        nextActionDate: null,
        nextActionHour: null,
      },
      draft: {
        dependedIssueUrls: [],
        nextActionDate: null,
        nextActionHour: null,
      },
      expected: false,
    },
    {
      current: {
        dependedIssueUrls: ['first'],
        nextActionDate: '2026-12-14',
        nextActionHour: 1,
      },
      draft: {
        dependedIssueUrls: ['second'],
        nextActionDate: '2026-12-14',
        nextActionHour: 1,
      },
      expected: true,
    },
    {
      current: {
        dependedIssueUrls: ['first'],
        nextActionDate: '2026-12-14',
        nextActionHour: 1,
      },
      draft: {
        dependedIssueUrls: ['first'],
        nextActionDate: '2026-12-15',
        nextActionHour: 1,
      },
      expected: true,
    },
    {
      current: {
        dependedIssueUrls: ['first'],
        nextActionDate: '2026-12-14',
        nextActionHour: 1,
      },
      draft: {
        dependedIssueUrls: ['first'],
        nextActionDate: '2026-12-14',
        nextActionHour: 2,
      },
      expected: true,
    },
    {
      current: {
        dependedIssueUrls: ['first', 'second'],
        nextActionDate: null,
        nextActionHour: null,
      },
      draft: {
        dependedIssueUrls: ['second', 'first'],
        nextActionDate: null,
        nextActionHour: null,
      },
      expected: true,
    },
  ])(
    'detects whether a reactivation trigger changed',
    ({ current, draft, expected }) => {
      expect(
        isReactivationTriggerChanged(
          current as ReactivationTriggerValue,
          draft as ReactivationTriggerValue,
        ),
      ).toBe(expected);
    },
  );

  it.each([
    {
      value: {
        dependedIssueUrls: [],
        nextActionDate: '2026-12-14',
        nextActionHour: 1,
      },
      expected:
        'Reactivation Trigger saved: no depended issue, 2026-12-14 01:00 UTC',
    },
    {
      value: {
        dependedIssueUrls: ['first', 'second'],
        nextActionDate: '2026-12-14',
        nextActionHour: 1,
      },
      expected:
        'Reactivation Trigger saved: depended issue first, second, 2026-12-14 01:00 UTC',
    },
    {
      value: {
        dependedIssueUrls: [],
        nextActionDate: '2026-12-14',
        nextActionHour: null,
      },
      expected:
        'Reactivation Trigger saved: no depended issue, 2026-12-14 (no hour)',
    },
    {
      value: { dependedIssueUrls: [], nextActionDate: null, nextActionHour: 1 },
      expected:
        'Reactivation Trigger saved: no depended issue, 01:00 UTC (no date)',
    },
    {
      value: {
        dependedIssueUrls: [],
        nextActionDate: null,
        nextActionHour: null,
      },
      expected:
        'Reactivation Trigger saved: no depended issue, no next action date or hour',
    },
  ])('formats saved message: $expected', ({ value, expected }) => {
    expect(
      formatReactivationTriggerSavedMessage(value as ReactivationTriggerValue),
    ).toBe(expected);
  });
});
