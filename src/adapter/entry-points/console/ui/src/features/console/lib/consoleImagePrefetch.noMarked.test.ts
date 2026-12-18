jest.mock('marked', () => {
  const actual = jest.requireActual<typeof import('marked')>('marked');
  const markedCall = jest.fn(() => {
    throw new Error('marked must not run in the image prefetch path');
  });
  return {
    ...actual,
    marked: { ...actual.marked, lexer: markedCall, walkTokens: markedCall },
  };
});

import { extractProxyableImageUrlsFromMarkdown } from './consoleImagePrefetch';

test('extracts image URLs without invoking marked', () => {
  expect(
    extractProxyableImageUrlsFromMarkdown(
      '![image](https://github.com/user-attachments/assets/no-marked)',
    ),
  ).toEqual(['https://github.com/user-attachments/assets/no-marked']);
});
