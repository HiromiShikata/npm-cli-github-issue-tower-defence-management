import type { InboundMeetingNotesDocumentReader } from '../../domain/entities/inboundMessage/InboundIngestConfig';
import { google } from 'googleapis';

type GoogleDriveReader = Extract<
  InboundMeetingNotesDocumentReader,
  { kind: 'googleDrive' }
>;

const fileIdOf = (documentUrl: string): string => {
  const match = documentUrl.match(
    /^https:\/\/docs\.google\.com\/document\/d\/([^/?#]+)(?:\/edit)?(?:\?[^#]*)?(?:#.*)?$/,
  );
  if (match === null)
    throw new Error(`not a Google Docs document URL: ${documentUrl}`);
  return match[1];
};

export const googleDriveDocumentTextExporter = async (input: {
  fileId: string;
  serviceAccountKeyFilePath: string;
  mailboxAddress: string;
}): Promise<string> => {
  const auth = new google.auth.GoogleAuth({
    keyFile: input.serviceAccountKeyFilePath,
    scopes: ['https://www.googleapis.com/auth/drive.readonly'],
    clientOptions: { subject: input.mailboxAddress },
  });
  const drive = google.drive({ version: 'v3', auth });
  const response = await drive.files.export(
    { fileId: input.fileId, mimeType: 'text/plain' },
    { responseType: 'text' },
  );
  return String(response.data);
};

export class GoogleDriveMeetingNotesDocumentRepository {
  constructor(
    private readonly exportDocumentAsText: (input: {
      fileId: string;
      serviceAccountKeyFilePath: string;
      mailboxAddress: string;
    }) => Promise<string>,
  ) {}

  async readDocumentText(input: {
    documentUrl: string;
    reader: GoogleDriveReader;
  }): Promise<string> {
    const fileId = fileIdOf(input.documentUrl);
    try {
      return await this.exportDocumentAsText({
        fileId,
        serviceAccountKeyFilePath: input.reader.serviceAccountKeyFilePath,
        mailboxAddress: input.reader.mailboxAddress,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`${input.documentUrl}: ${reason}`, { cause: error });
    }
  }
}
