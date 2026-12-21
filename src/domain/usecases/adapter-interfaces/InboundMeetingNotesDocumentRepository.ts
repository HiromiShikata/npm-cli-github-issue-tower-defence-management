export interface InboundMeetingNotesDocumentRepository {
  readDocumentText(input: {
    command: readonly string[];
    documentUrl: string;
  }): Promise<string>;
}
