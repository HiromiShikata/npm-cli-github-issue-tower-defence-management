import { ChromeCdpMeetingNotesDocumentRepository } from './ChromeCdpMeetingNotesDocumentRepository';
import { DispatchingMeetingNotesDocumentRepository } from './DispatchingMeetingNotesDocumentRepository';
import { GoogleDriveMeetingNotesDocumentRepository } from './GoogleDriveMeetingNotesDocumentRepository';

const documentUrl =
  'https://docs.google.com/document/d/meeting-456?usp=sharing';
const reader = {
  serviceAccountKeyFilePath: '/credentials/drive-reader.json',
  mailboxAddress: 'mailbox@example.com',
};

describe('GoogleDriveMeetingNotesDocumentRepository', () => {
  it('exports the document id with the configured service account and mailbox', async () => {
    const exportDocumentAsText = jest.fn(
      async (input: {
        fileId: string;
        serviceAccountKeyFilePath: string;
        mailboxAddress: string;
      }) => {
        expect(input).toEqual({
          fileId: 'meeting-456',
          serviceAccountKeyFilePath: reader.serviceAccountKeyFilePath,
          mailboxAddress: reader.mailboxAddress,
        });
        return 'drive meeting text';
      },
    );
    const repository = new GoogleDriveMeetingNotesDocumentRepository(
      exportDocumentAsText,
    );

    await expect(
      repository.readDocumentText(documentUrl, reader),
    ).resolves.toBe('drive meeting text');
  });

  it('propagates an exporter failure with the document URL', async () => {
    const exportDocumentAsText = jest.fn(async () => {
      throw new Error('permission denied');
    });
    const repository = new GoogleDriveMeetingNotesDocumentRepository(
      exportDocumentAsText,
    );

    await expect(
      repository.readDocumentText(documentUrl, reader),
    ).rejects.toThrow(`${documentUrl}: permission denied`);
  });

  it.each([
    'https://example.com/document/d/meeting-456',
    'https://docs.google.com/spreadsheets/d/meeting-456',
    'https://docs.google.com/document/d/',
  ])('rejects non-Google-Docs URL %s without exporting', async (invalidUrl) => {
    const exportDocumentAsText = jest.fn(async () => 'unused');
    const repository = new GoogleDriveMeetingNotesDocumentRepository(
      exportDocumentAsText,
    );

    await expect(
      repository.readDocumentText(invalidUrl, reader),
    ).rejects.toThrow('not a Google Docs document URL');
    expect(exportDocumentAsText).not.toHaveBeenCalled();
  });
});

describe('DispatchingMeetingNotesDocumentRepository', () => {
  it.each([
    { kind: 'browserSession' as const, expected: 'browser text' },
    { kind: 'googleDrive' as const, expected: 'drive text' },
  ])(
    'routes a $kind reader to only its matching repository',
    async ({ kind, expected }) => {
      const browserRepository = {
        readDocumentText: jest.fn(async () => 'browser text'),
      } as unknown as ChromeCdpMeetingNotesDocumentRepository;
      const driveRepository = {
        readDocumentText: jest.fn(async () => 'drive text'),
      } as unknown as GoogleDriveMeetingNotesDocumentRepository;
      const repository = new DispatchingMeetingNotesDocumentRepository(
        browserRepository,
        driveRepository,
      );
      const reader =
        kind === 'browserSession'
          ? { kind, cdpEndpointUrl: 'http://127.0.0.1:9222' }
          : {
              kind,
              serviceAccountKeyFilePath: '/credentials/drive-reader.json',
              mailboxAddress: 'mailbox@example.com',
            };

      await expect(
        repository.readDocumentText({ documentUrl, reader }),
      ).resolves.toBe(expected);
      if (kind === 'browserSession') {
        expect(browserRepository.readDocumentText).toHaveBeenCalledWith({
          documentUrl,
          reader,
        });
        expect(driveRepository.readDocumentText).not.toHaveBeenCalled();
      } else {
        expect(driveRepository.readDocumentText).toHaveBeenCalledWith({
          documentUrl,
          reader,
        });
        expect(browserRepository.readDocumentText).not.toHaveBeenCalled();
      }
    },
  );

  it('rejects an invalid URL before either reader is called', async () => {
    const browserRepository = {
      readDocumentText: jest.fn(async () => 'unused'),
    } as unknown as ChromeCdpMeetingNotesDocumentRepository;
    const driveRepository = {
      readDocumentText: jest.fn(async () => 'unused'),
    } as unknown as GoogleDriveMeetingNotesDocumentRepository;
    const repository = new DispatchingMeetingNotesDocumentRepository(
      browserRepository,
      driveRepository,
    );

    await expect(
      repository.readDocumentText({
        documentUrl: 'https://example.com/not-a-doc',
        reader: {
          kind: 'googleDrive',
          serviceAccountKeyFilePath: '/credentials/drive-reader.json',
          mailboxAddress: 'mailbox@example.com',
        },
      }),
    ).rejects.toThrow('not a Google Docs document URL');
    expect(browserRepository.readDocumentText).not.toHaveBeenCalled();
    expect(driveRepository.readDocumentText).not.toHaveBeenCalled();
  });
});
