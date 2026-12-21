import type { OwnerCalendarConfig } from '../../services/inboundMessage/inboundOwnerCalendarConfigParse';

export type InboundNewTaskLabelRule = {
  titleIncludesAny: string[];
  labelNames: string[];
};

export type InboundIngestProjectConfig = {
  projectCode: string;
  taskRepository: string;
  criteriaFilePath: string;
  skipLabelIds: string[];
  newTaskLabelNames: string[];
  newTaskLabelRules: InboundNewTaskLabelRule[];
  maxNewTasksPer10Minutes?: number;
};

export type InboundIngestConfig = {
  ownerCalendar?: OwnerCalendarConfig;
  stateFilePath: string;
  triageModel: string;
  projects: InboundIngestProjectConfig[];
};
