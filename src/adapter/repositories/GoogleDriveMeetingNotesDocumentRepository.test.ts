import type { InboundMeetingNotesDocumentReader } from '../../domain/entities/inboundMessage/InboundIngestConfig';
import { DispatchingMeetingNotesDocumentRepository } from './DispatchingMeetingNotesDocumentRepository';
import { GoogleDriveMeetingNotesDocumentRepository } from './GoogleDriveMeetingNotesDocumentRepository';

const documentUrl =
  'https://docs.google.com/document/d/meeting-456?usp=sharing';
const reader = {
  kind: 'googleDrive' as const,
  serviceAccountKeyFilePath: '/credentials/drive-reader.json',
  mailboxAddress: 'mailbox@example.com',
};

describe('GoogleDriveMeetingNotesDocumentRepository', () => {
  it('exports the document with every configured reader value and returns text unchanged', async () => {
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
      repository.readDocumentText({ documentUrl, reader }),
    ).resolves.toBe('drive meeting text');
  });

  it('rethrows an exporter failure mentioning the document URL', async () => {
    const exportDocumentAsText = jest.fn(async () => {
      throw new Error('permission denied');
    });
    const repository = new GoogleDriveMeetingNotesDocumentRepository(
      exportDocumentAsText,
    );

    await expect(
      repository.readDocumentText({ documentUrl, reader }),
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
      repository.readDocumentText({ documentUrl: invalidUrl, reader }),
    ).rejects.toThrow('not a Google Docs document URL');
    expect(exportDocumentAsText).not.toHaveBeenCalled();
  });
});

describe('DispatchingMeetingNotesDocumentRepository', () => {
  it.each([
    {
      reader: {
        kind: 'browserSession' as const,
        cdpEndpointUrl: 'http://127.0.0.1:9333',
      },
      expected: 'browser text',
    },
    { reader, expected: 'drive text' },
  ])(
    'routes $reader.kind to only its matching repository',
    async ({ reader, expected }) => {
      const browserRepository = {
        readDocumentText: jest.fn(
          async (_input: {
            documentUrl: string;
            reader: InboundMeetingNotesDocumentReader;
          }) => 'browser text',
        ),
      };
      const driveRepository = {
        readDocumentText: jest.fn(
          async (_input: {
            documentUrl: string;
            reader: InboundMeetingNotesDocumentReader;
          }) => 'drive text',
        ),
      };
      const repository = new DispatchingMeetingNotesDocumentRepository(
        browserRepository,
        driveRepository,
      );
      const input = { documentUrl, reader };

      await expect(repository.readDocumentText(input)).resolves.toBe(expected);
      if (reader.kind === 'browserSession') {
        expect(browserRepository.readDocumentText.mock.calls[0][0]).toBe(input);
        expect(driveRepository.readDocumentText).not.toHaveBeenCalled();
      } else {
        expect(driveRepository.readDocumentText.mock.calls[0][0]).toBe(input);
        expect(browserRepository.readDocumentText).not.toHaveBeenCalled();
      }
    },
  );
});
