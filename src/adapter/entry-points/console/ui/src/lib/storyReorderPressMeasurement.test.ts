import { selectStoryReorderClickProcessingMs } from './storyReorderPressMeasurement';

describe('selectStoryReorderClickProcessingMs', () => {
  it('selects processing time only from the matching click entry', () => {
    const cases = [
      {
        input: {
          entries: [
            {
              name: 'click',
              startTime: 42,
              processingStart: 43.25,
              processingEnd: 49.75,
            },
          ],
          clickTimeStamp: 42,
          paintMs: 75,
        },
        expected: 6.5,
      },
      {
        input: {
          entries: [
            {
              name: 'click',
              startTime: 99.2,
              processingStart: 100,
              processingEnd: 108,
            },
          ],
          clickTimeStamp: 100,
          paintMs: 75,
        },
        expected: 8,
      },
      {
        input: {
          entries: [
            {
              name: 'click',
              startTime: 40,
              processingStart: 41,
              processingEnd: 48,
            },
          ],
          clickTimeStamp: 50,
          paintMs: 75,
        },
        expected: 75,
      },
      {
        input: {
          entries: [
            {
              name: 'click',
              startTime: 60,
              processingStart: 61,
              processingEnd: 68,
            },
          ],
          clickTimeStamp: 50,
          paintMs: 75,
        },
        expected: 75,
      },
      {
        input: {
          entries: [],
          clickTimeStamp: 50,
          paintMs: 75,
        },
        expected: 75,
      },
      {
        input: {
          entries: [
            {
              name: 'pointerdown',
              startTime: 50,
              processingStart: 51,
              processingEnd: 58,
            },
          ],
          clickTimeStamp: 50,
          paintMs: 75,
        },
        expected: 75,
      },
      {
        input: {
          entries: [
            {
              name: 'click',
              startTime: 50.8,
              processingStart: 51,
              processingEnd: 59,
            },
            {
              name: 'keydown',
              startTime: 20,
              processingStart: 21,
              processingEnd: 22,
            },
          ],
          clickTimeStamp: 50,
          paintMs: 75,
        },
        expected: 8,
      },
      {
        input: {
          entries: [
            {
              name: 'click',
              startTime: 50.9,
              processingStart: 51,
              processingEnd: 59,
            },
            {
              name: 'click',
              startTime: 50.2,
              processingStart: 52,
              processingEnd: 54,
            },
          ],
          clickTimeStamp: 50,
          paintMs: 75,
        },
        expected: 2,
      },
      {
        input: {
          entries: [
            {
              name: 'click',
              startTime: 50,
              processingStart: 0,
              processingEnd: 108.56,
            },
          ],
          clickTimeStamp: 75,
          paintMs: 75.945,
        },
        expected: 75.945,
      },
    ];

    for (const testCase of cases) {
      expect(selectStoryReorderClickProcessingMs(testCase.input)).toBe(
        testCase.expected,
      );
    }
  });
});
