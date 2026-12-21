import type { InboundMeetingNotesDocumentRepository } from '../../domain/usecases/adapter-interfaces/InboundMeetingNotesDocumentRepository';
import type { InboundMeetingNotesDocumentReader } from '../../domain/entities/inboundMessage/InboundIngestConfig';
import { ChromeCdpMeetingNotesDocumentRepository } from './ChromeCdpMeetingNotesDocumentRepository';
import { GoogleDriveMeetingNotesDocumentRepository } from './GoogleDriveMeetingNotesDocumentRepository';

export class DispatchingMeetingNotesDocumentRepository implements InboundMeetingNotesDocumentRepository {
  constructor(
    private readonly browserRepository: ChromeCdpMeetingNotesDocumentRepository,
    private readonly driveRepository: GoogleDriveMeetingNotesDocumentRepository,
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
    if (input.reader.kind === 'browserSession')
      return this.browserRepository.readDocumentText({
        documentUrl: input.documentUrl,
        reader: input.reader,
      });
    return this.driveRepository.readDocumentText({
      documentUrl: input.documentUrl,
      reader: input.reader,
    });
  }
}
