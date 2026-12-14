export type InboundIngestProjectConfig = {
  projectCode: string;
  taskRepository: string;
  criteriaFilePath: string;
  skipLabelIds: string[];
  newTaskLabelNames: string[];
  maxNewTasksPer10Minutes?: number;
};

export type InboundIngestConfig = {
  stateFilePath: string;
  triageModel: string;
  projects: InboundIngestProjectConfig[];
};
