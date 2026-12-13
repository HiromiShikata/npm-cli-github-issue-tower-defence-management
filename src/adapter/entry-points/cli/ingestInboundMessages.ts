import fs from 'fs';
import YAML from 'yaml';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundProcessedStateRepository } from '../../../domain/usecases/adapter-interfaces/InboundProcessedStateRepository';
import { INBOUND_TRIAGE_CRITERIA_MAX_BYTES } from '../../../domain/services/inboundMessage/inboundTriage';
import { parseInboundIngestConfig } from '../../../domain/services/inboundMessage/inboundIngestConfigParse';
import { parseInboundMessages } from '../../../domain/services/inboundMessage/inboundMessagesParse';
import {
  ProcessInboundMessagesUseCase,
  type ProcessInboundMessagesResult,
} from '../../../domain/usecases/ProcessInboundMessagesUseCase';
import { ClaudeCliInboundTriageRepository } from '../../repositories/ClaudeCliInboundTriageRepository';
import { GhCliInboundTaskRepository } from '../../repositories/GhCliInboundTaskRepository';
import { NodeFileInboundProcessedStateRepository } from '../../repositories/NodeFileInboundProcessedStateRepository';

export type IngestInboundMessagesOptions = {
  configFilePath: string;
  projectCode: string;
  messagesFilePath: string;
};

export const ingestInboundMessages = async (
  options: IngestInboundMessagesOptions,
  commandRunner: LocalCommandRunner,
  processedStateRepository?: InboundProcessedStateRepository,
): Promise<ProcessInboundMessagesResult & { failedCount: number }> => {
  const configDocument: unknown = YAML.parse(
    fs.readFileSync(options.configFilePath, 'utf8'),
  );
  if (
    typeof configDocument !== 'object' ||
    configDocument === null ||
    !('inboundMessageIngest' in configDocument)
  ) {
    throw new Error('config file must have an inboundMessageIngest section');
  }
  const config = parseInboundIngestConfig(configDocument.inboundMessageIngest);
  const project = config.projects.find(
    (candidate) => candidate.projectCode === options.projectCode,
  );
  if (project === undefined) {
    throw new Error(
      `projectCode ${options.projectCode} is not in inboundMessageIngest.projects`,
    );
  }
  const criteriaText = fs.readFileSync(project.criteriaFilePath, 'utf8');
  if (
    Buffer.byteLength(criteriaText, 'utf8') > INBOUND_TRIAGE_CRITERIA_MAX_BYTES
  ) {
    throw new Error(
      `criteria file is longer than ${INBOUND_TRIAGE_CRITERIA_MAX_BYTES} bytes in UTF-8 and cannot be passed as one argument`,
    );
  }
  const messagesDocument: unknown = JSON.parse(
    fs.readFileSync(options.messagesFilePath, 'utf8'),
  );
  const messages = parseInboundMessages(messagesDocument);
  const useCase = new ProcessInboundMessagesUseCase({
    triageRepository: new ClaudeCliInboundTriageRepository(commandRunner),
    taskRepository: new GhCliInboundTaskRepository(commandRunner),
    processedStateRepository:
      processedStateRepository ??
      new NodeFileInboundProcessedStateRepository(config.stateFilePath),
  });
  const result = await useCase.execute({
    project,
    triageModel: config.triageModel,
    criteriaText,
    messages,
  });
  return {
    ...result,
    failedCount: result.outcomes.filter(
      (outcome) => outcome.outcome === 'failed',
    ).length,
  };
};
