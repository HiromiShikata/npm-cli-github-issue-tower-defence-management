import fs from 'fs';
import YAML from 'yaml';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundProcessedStateRepository } from '../../../domain/usecases/adapter-interfaces/InboundProcessedStateRepository';
import { INBOUND_TRIAGE_CRITERIA_MAX_BYTES } from '../../../domain/services/inboundMessage/inboundTriage';
import { parseInboundIngestConfig } from '../../../domain/services/inboundMessage/inboundIngestConfigParse';
import { parseInboundMessages } from '../../../domain/services/inboundMessage/inboundMessagesParse';
import { parseInboundServeConfig } from '../../../domain/services/inboundMessage/inboundServeConfigParse';
import {
  releaseNewTaskSlot,
  reserveNewTaskSlot,
} from '../../../domain/services/inboundMessage/newTaskReservation';
import {
  ProcessInboundMessagesUseCase,
  type ProcessInboundMessagesResult,
} from '../../../domain/usecases/ProcessInboundMessagesUseCase';
import { ClaudeCliInboundTriageRepository } from '../../repositories/ClaudeCliInboundTriageRepository';
import { OauthTokenSelectForTriage } from '../../repositories/OauthTokenSelectForTriage';
import { resolveTokenListJsonPath } from '../handlers/OauthTokenSelectHandler';
import { loadConfigFile } from './projectConfig';
import { GhCliInboundTaskRepository } from '../../repositories/GhCliInboundTaskRepository';
import { NodeFileInboundProcessedStateRepository } from '../../repositories/NodeFileInboundProcessedStateRepository';
import { NodeFileInboundServeStateRepository } from '../../repositories/NodeFileInboundServeStateRepository';
import type { InboundServeStateRepository } from '../../../domain/usecases/adapter-interfaces/InboundServeStateRepository';

export type IngestInboundMessagesOptions = {
  configFilePath: string;
  projectCode: string;
  messagesFilePath: string;
  tokenConfigFilePath?: string;
};

export const ingestInboundMessages = async (
  options: IngestInboundMessagesOptions,
  commandRunner: LocalCommandRunner,
  processedStateRepository?: InboundProcessedStateRepository,
  reservationRepository?: InboundServeStateRepository,
): Promise<
  ProcessInboundMessagesResult & {
    failedCount: number;
    rateLimitedCount: number;
  }
> => {
  const configDocument: unknown = YAML.parse(
    fs.readFileSync(options.configFilePath, 'utf8'),
  );
  const configuredTokenListJsonPath = loadConfigFile(
    options.tokenConfigFilePath ?? options.configFilePath,
  ).claudeCodeOauthTokenListJsonPath;
  if (
    options.tokenConfigFilePath !== undefined &&
    configuredTokenListJsonPath === undefined
  )
    throw new Error(
      'token configuration must contain claudeCodeOauthTokenListJsonPath as a string',
    );
  const tokenListJsonPath =
    configuredTokenListJsonPath ?? resolveTokenListJsonPath(null);
  if (tokenListJsonPath === null)
    process.stderr.write(
      'inbound triage OAuth token source is not configured: provide --tokenConfigFilePath, claudeCodeOauthTokenListJsonPath in --configFilePath, or CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH; triage will fail until it is configured.\n',
    );
  if (
    typeof configDocument !== 'object' ||
    configDocument === null ||
    !('inboundMessageIngest' in configDocument)
  ) {
    throw new Error('config file must have an inboundMessageIngest section');
  }
  const config = parseInboundIngestConfig(configDocument.inboundMessageIngest);
  const inboundMessageIngest = configDocument.inboundMessageIngest;
  const serveConfig =
    typeof inboundMessageIngest === 'object' &&
    inboundMessageIngest !== null &&
    'serve' in inboundMessageIngest &&
    inboundMessageIngest.serve !== undefined
      ? parseInboundServeConfig(inboundMessageIngest.serve)
      : null;
  const stateRepository =
    reservationRepository ??
    new NodeFileInboundServeStateRepository(
      serveConfig?.stateFilePath ??
        `${config.stateFilePath}.new-task-reservations.json`,
    );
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
    triageRepository: new ClaudeCliInboundTriageRepository(
      commandRunner,
      new OauthTokenSelectForTriage(tokenListJsonPath),
    ),
    taskRepository: new GhCliInboundTaskRepository(commandRunner),
    processedStateRepository:
      processedStateRepository ??
      new NodeFileInboundProcessedStateRepository(config.stateFilePath),
  });
  const reservations: string[] = [];
  const reserveNewTask = (): boolean => {
    const nowIso = new Date().toISOString();
    const current = stateRepository.load().recentNewTaskCreatedAtIso;
    const reservation = reserveNewTaskSlot(
      current,
      nowIso,
      project.maxNewTasksPer10Minutes ?? 5,
    );
    if (!reservation.reserved) {
      if (reservation.reservations.length !== current.length)
        stateRepository.update(() => ({
          recentNewTaskCreatedAtIso: reservation.reservations,
        }));
      return false;
    }
    reservations.push(nowIso);
    stateRepository.update(() => ({
      recentNewTaskCreatedAtIso: reservation.reservations,
    }));
    return true;
  };
  const releaseNewTaskReservation = (): void => {
    const reservationIso = reservations.pop();
    if (reservationIso === undefined) return;
    stateRepository.update((current) => {
      const reservations = releaseNewTaskSlot(
        current.recentNewTaskCreatedAtIso,
        reservationIso,
      );
      return reservations === current.recentNewTaskCreatedAtIso
        ? {}
        : { recentNewTaskCreatedAtIso: reservations };
    });
  };
  const result = await useCase.execute({
    project,
    triageModel: config.triageModel,
    criteriaText,
    messages,
    reserveNewTask,
    releaseNewTaskReservation,
  });
  const resultWithCounts = {
    ...result,
    failedCount: result.outcomes.filter(
      (outcome) => outcome.outcome === 'failed',
    ).length,
    rateLimitedCount: result.outcomes.filter(
      (outcome) => outcome.outcome === 'rateLimited',
    ).length,
  };
  Object.defineProperty(resultWithCounts, 'rateLimitedCount', {
    value: resultWithCounts.rateLimitedCount,
    enumerable: false,
  });
  return resultWithCounts;
};
