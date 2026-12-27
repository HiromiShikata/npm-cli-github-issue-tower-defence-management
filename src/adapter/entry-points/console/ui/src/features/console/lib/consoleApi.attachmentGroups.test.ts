import {
  ATTACHMENT_UPLOAD_GROUP_MAX_BASE64_CHARS,
  groupAttachmentFilesForUpload,
  mergeAttachmentUploadResults,
} from './consoleApi';

const fileOf = (fileName: string, base64Chars: number) => ({
  fileName,
  contentBase64: 'a'.repeat(base64Chars),
});

describe('groupAttachmentFilesForUpload', () => {
  const budget = ATTACHMENT_UPLOAD_GROUP_MAX_BASE64_CHARS;

  it.each([
    {
      name: 'no files make no request',
      files: [],
      expected: [],
    },
    {
      name: 'files that together fit the budget share one request',
      files: [fileOf('a', 10), fileOf('b', 20)],
      expected: [['a', 'b']],
    },
    {
      name: 'a file that would overflow the budget starts a new request',
      files: [fileOf('a', budget - 10), fileOf('b', 20), fileOf('c', 5)],
      expected: [['a'], ['b', 'c']],
    },
    {
      name: 'a file larger than the budget is sent alone',
      files: [fileOf('a', 5), fileOf('big', budget + 1), fileOf('c', 5)],
      expected: [['a'], ['big'], ['c']],
    },
  ])('$name', ({ files, expected }) => {
    const groups = groupAttachmentFilesForUpload(files).map((group) =>
      group.map((file) => file.fileName),
    );
    expect(groups).toEqual(expected);
  });

  it('keeps every request within the budget unless a single file alone exceeds it', () => {
    const files = Array.from({ length: 7 }, (_, index) =>
      fileOf(`f${index}`, 60_000_000),
    );
    for (const group of groupAttachmentFilesForUpload(files)) {
      const chars = group.reduce(
        (total, file) => total + file.contentBase64.length,
        0,
      );
      expect(chars <= budget || group.length === 1).toBe(true);
    }
  });
});

describe('mergeAttachmentUploadResults', () => {
  it('concatenates the result arrays of every request in order', () => {
    const merged = mergeAttachmentUploadResults([
      JSON.stringify([{ fileName: 'a', markdown: '[a]' }]),
      JSON.stringify([{ fileName: 'b', markdown: '[b]' }]),
    ]);
    expect(JSON.parse(merged)).toEqual([
      { fileName: 'a', markdown: '[a]' },
      { fileName: 'b', markdown: '[b]' },
    ]);
  });

  it('rejects a response that is not a result array', () => {
    expect(() => mergeAttachmentUploadResults(['{"ok":true}'])).toThrow(
      'attachment results were not returned',
    );
  });
});
