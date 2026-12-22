import fs from 'fs';
import os from 'os';
import path from 'path';
import { NodeFileOwnerReplyTaskCreatedRepository } from './NodeFileOwnerReplyTaskCreatedRepository';

const createFilePath = async (): Promise<string> =>
  path.join(
    await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'owner-reply-tasks-created-'),
    ),
    'owner-reply-tasks-created.json',
  );

describe('NodeFileOwnerReplyTaskCreatedRepository', () => {
  it('reads no issue URLs before any append, keeps each URL once, and rejects an unexpected shape', async () => {
    const cases: {
      name: string;
      fileContent: string | null;
      expected: string[] | 'throws';
    }[] = [
      { name: 'no file yet', fileContent: null, expected: [] },
      {
        name: 'a stored list of URLs',
        fileContent: JSON.stringify({ issueUrls: ['https://e/1'] }),
        expected: ['https://e/1'],
      },
      {
        name: 'a state without an issueUrls array',
        fileContent: JSON.stringify({ pending: [] }),
        expected: 'throws',
      },
      {
        name: 'an issueUrls array holding a non-string',
        fileContent: JSON.stringify({ issueUrls: [1] }),
        expected: 'throws',
      },
    ];
    for (const testCase of cases) {
      const filePath = await createFilePath();
      if (testCase.fileContent !== null)
        await fs.promises.writeFile(filePath, testCase.fileContent);
      const repository = new NodeFileOwnerReplyTaskCreatedRepository(filePath);
      const actual =
        testCase.expected === 'throws'
          ? await repository.readIssueUrls().then(
              () => 'resolved',
              () => 'throws',
            )
          : await repository.readIssueUrls();
      expect({ name: testCase.name, actual }).toEqual({
        name: testCase.name,
        actual: testCase.expected,
      });
    }
  });

  it('appends URLs without duplicates across calls, and writes nothing for an empty append', async () => {
    const filePath = await createFilePath();
    const repository = new NodeFileOwnerReplyTaskCreatedRepository(filePath);
    await repository.appendIssueUrls([]);
    expect(fs.existsSync(filePath)).toBe(false);
    await repository.appendIssueUrls(['https://e/1', 'https://e/2']);
    await repository.appendIssueUrls(['https://e/2', 'https://e/3']);
    const storedState: unknown = JSON.parse(
      await fs.promises.readFile(filePath, 'utf8'),
    );
    expect({
      stored: storedState,
      read: await repository.readIssueUrls(),
    }).toEqual({
      stored: { issueUrls: ['https://e/1', 'https://e/2', 'https://e/3'] },
      read: ['https://e/1', 'https://e/2', 'https://e/3'],
    });
  });
});
