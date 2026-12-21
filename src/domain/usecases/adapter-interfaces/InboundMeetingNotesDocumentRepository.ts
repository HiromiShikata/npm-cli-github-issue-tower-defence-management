import type { InboundMeetingNotesDocumentReader } from '../../entities/inboundMessage/InboundIngestConfig';

export interface InboundMeetingNotesDocumentRepository {
  readDocumentText(input: {
    documentUrl: string;
    reader: InboundMeetingNotesDocumentReader;
  }): Promise<string>;
}
