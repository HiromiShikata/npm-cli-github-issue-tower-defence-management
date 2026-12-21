import type { InboundMeetingNotesDocumentRepository } from '../../domain/usecases/adapter-interfaces/InboundMeetingNotesDocumentRepository';
import type { InboundMeetingNotesDocumentReader } from '../../domain/entities/inboundMessage/InboundIngestConfig';
import { ChromeCdpMeetingNotesDocumentRepository } from './ChromeCdpMeetingNotesDocumentRepository';
import { GoogleDriveMeetingNotesDocumentRepository } from './GoogleDriveMeetingNotesDocumentRepository';

type BrowserMeetingNotesInput = {
  documentUrl: string;
  reader: Extract<
    InboundMeetingNotesDocumentReader,
    { kind: 'browserSession' }
  >;
};
type GoogleDriveMeetingNotesInput = {
  documentUrl: string;
  reader: Extract<InboundMeetingNotesDocumentReader, { kind: 'googleDrive' }>;
};

const isBrowserMeetingNotesInput = (input: {
  documentUrl: string;
  reader: InboundMeetingNotesDocumentReader;
}): input is BrowserMeetingNotesInput => input.reader.kind === 'browserSession';

const isGoogleDriveMeetingNotesInput = (input: {
  documentUrl: string;
  reader: InboundMeetingNotesDocumentReader;
}): input is GoogleDriveMeetingNotesInput =>
  input.reader.kind === 'googleDrive';

export class DispatchingMeetingNotesDocumentRepository implements InboundMeetingNotesDocumentRepository {
  constructor(
    private readonly browserRepository: Pick<
      ChromeCdpMeetingNotesDocumentRepository,
      'readDocumentText'
    >,
    private readonly driveRepository: Pick<
      GoogleDriveMeetingNotesDocumentRepository,
      'readDocumentText'
    >,
  ) {}

  readDocumentText(input: {
    documentUrl: string;
    reader: InboundMeetingNotesDocumentReader;
  }): Promise<string> {
    if (
      !/^https:\/\/docs\.google\.com\/document\/d\/[^/?#]+(?:\/edit)?(?:\?[^#]*)?(?:#.*)?$/.test(
        input.documentUrl,
      )
    )
      return Promise.reject(
        new Error(`not a Google Docs document URL: ${input.documentUrl}`),
      );
    if (isBrowserMeetingNotesInput(input))
      return this.browserRepository.readDocumentText(input);
    if (isGoogleDriveMeetingNotesInput(input))
      return this.driveRepository.readDocumentText(input);
    return Promise.reject(new Error('unsupported meeting notes reader'));
  }
}
