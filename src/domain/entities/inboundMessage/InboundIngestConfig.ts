export type InboundNewTaskLabelRule = {
  titleIncludesAny: string[];
  labelNames: string[];
};

export type InboundMeetingNotesDocumentReader =
  | { kind: 'browserSession'; cdpEndpointUrl: string }
  | {
      kind: 'browserSession';
      browserProfileName: string;
      browserPortCommand: string[];
    }
  | {
      kind: 'googleDrive';
      serviceAccountKeyFilePath: string;
      mailboxAddress: string;
    };

export type InboundIngestProjectConfig = {
  projectCode: string;
  taskRepository: string;
  criteriaFilePath: string;
  skipLabelIds: string[];
  newTaskLabelNames: string[];
  newTaskLabelRules: InboundNewTaskLabelRule[];
  maxNewTasksPer10Minutes?: number;
  meetingNotesDocumentReader?: InboundMeetingNotesDocumentReader;
  meetingNotesSenderAddresses?: string[];
};

export type InboundIngestConfig = {
  stateFilePath: string;
  triageModel: string;
  projects: InboundIngestProjectConfig[];
};
