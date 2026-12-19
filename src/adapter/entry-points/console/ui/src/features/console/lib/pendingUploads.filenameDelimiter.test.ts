import {
  claimPendingUploads,
  registerPendingUploadBatch,
  uploadingPlaceholderFor,
} from './pendingUploads';

describe('pending upload placeholder filenames', () => {
  it('matches a placeholder by its complete filename when it contains the delimiter', async () => {
    const fileName = 'diagram]().png';
    registerPendingUploadBatch(
      'delimiter-scope',
      [fileName],
      Promise.resolve(
        JSON.stringify([
          {
            status: 'uploaded',
            markdown: '![diagram](https://example.test/diagram)',
          },
        ]),
      ),
    );
    await expect(
      claimPendingUploads(
        'delimiter-scope',
        uploadingPlaceholderFor(fileName),
      ).resolve(),
    ).resolves.toBe('![diagram](https://example.test/diagram)');
  });
});
