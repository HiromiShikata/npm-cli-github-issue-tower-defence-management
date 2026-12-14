import { itemDetailTargetsFromListPayload } from './consoleItemDetailPrefetch';

describe('itemDetailTargetsFromListPayload story items', () => {
  const cases = [
    {
      name: 'stories-only payload',
      payload: {
        stories: [
          {
            items: [
              { url: 'https://github.com/o/r/issues/1', number: 1 },
              { url: 'https://github.com/o/r/issues/2', number: 2 },
            ],
          },
          {
            items: [{ url: 'https://github.com/o/r/issues/7', number: 7 }],
          },
        ],
      },
      expectedUrls: [
        'https://github.com/o/r/issues/1',
        'https://github.com/o/r/issues/2',
        'https://github.com/o/r/issues/7',
      ],
    },
    {
      name: 'items-only payload',
      payload: {
        items: [{ url: 'https://github.com/o/r/issues/3', number: 3 }],
      },
      expectedUrls: ['https://github.com/o/r/issues/3'],
    },
    {
      name: 'both payload sections',
      payload: {
        items: [
          { url: 'https://github.com/o/r/issues/4', number: 4 },
          { url: 'https://github.com/o/r/issues/5', number: 5 },
        ],
        stories: [
          {
            items: [
              { url: 'https://github.com/o/r/issues/5', number: 5 },
              { url: 'https://github.com/o/r/issues/6', number: 6 },
            ],
          },
        ],
      },
      expectedUrls: [
        'https://github.com/o/r/issues/4',
        'https://github.com/o/r/issues/5',
        'https://github.com/o/r/issues/6',
      ],
    },
    {
      name: 'empty payload',
      payload: {},
      expectedUrls: [],
    },
  ];

  it('includes every list target once for every payload shape', () => {
    for (const testCase of cases) {
      expect({
        name: testCase.name,
        urls: itemDetailTargetsFromListPayload(testCase.payload).map(
          (target) => target.url,
        ),
      }).toEqual({ name: testCase.name, urls: testCase.expectedUrls });
    }
  });
});
