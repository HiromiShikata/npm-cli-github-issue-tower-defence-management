import type { InboundWorkNeedGateConfig } from './InboundWorkNeedGateConfig';

export type InboundNewTaskLabelRule = {
  titleIncludesAny: string[];
  labelNames: string[];
};

export type InboundIngestProjectConfig = {
  projectCode: string;
  taskRepository: string;
  projectUrl: string;
  criteriaFilePath: string;
  skipLabelIds: string[];
  newTaskLabelNames: string[];
  newTaskLabelRules: InboundNewTaskLabelRule[];
  maxNewTasksPer10Minutes?: number;
};

export type InboundIngestConfig = {
  stateFilePath: string;
  triageModel: string;
  projects: InboundIngestProjectConfig[];
  workNeedGate?: InboundWorkNeedGateConfig;
};
