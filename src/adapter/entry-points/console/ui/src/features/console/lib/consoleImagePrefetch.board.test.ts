import * as imagePrefetch from './consoleImagePrefetch';

describe('buildBoardImageUrls', () => {
  it('collects body and comment images from every project and tab snapshot', () => {
    const buildBoardImageUrls = (imagePrefetch as Record<string, unknown>)
      .buildBoardImageUrls;
    expect(typeof buildBoardImageUrls).toBe('function');
    if (typeof buildBoardImageUrls !== 'function') return;

    expect(
      (buildBoardImageUrls as (snapshots: unknown) => string[])({
        projects: [
          {
            tabs: [
              {
                items: [
                  {
                    url: 'https://github.com/o/r/issues/1',
                    body: '![body](https://github.com/user-attachments/assets/body)',
                    comments: [
                      '![comment](https://team.githubusercontent.com/comment)',
                    ],
                  },
                ],
              },
            ],
          },
          {
            tabs: [
              {
                items: [
                  {
                    url: 'https://github.com/o/r/issues/2',
                    body: '![other](https://private-user-images.githubusercontent.com/other)',
                    comments: [],
                  },
                ],
              },
            ],
          },
        ],
      }),
    ).toEqual([
      'https://github.com/user-attachments/assets/body',
      'https://team.githubusercontent.com/comment',
      'https://private-user-images.githubusercontent.com/other',
    ]);
  });
});
