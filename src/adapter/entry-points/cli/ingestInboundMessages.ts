import fs from 'fs';
import YAML from 'yaml';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundProcessedStateRepository } from '../../../domain/usecases/adapter-interfaces/InboundProcessedStateRepository';
import { INBOUND_TRIAGE_CRITERIA_MAX_BYTES } from '../../../domain/services/inboundMessage/inboundTriage';
import { domainOfAddress } from '../../../domain/services/inboundMessage/inboundCandidateSearchTerms';
import { parseInboundIngestConfig } from '../../../domain/services/inboundMessage/inboundIngestConfigParse';
import { parseInboundMessages } from '../../../domain/services/inboundMessage/inboundMessagesParse';
import { parseInboundServeConfig } from '../../../domain/services/inboundMessage/inboundServeConfigParse';
import { gmailLabelNameForOutcome } from '../../../domain/services/inboundMessage/inboundOutcomeLabel';
import {
  releaseNewTaskSlot,
  reserveNewTaskSlot,
} from '../../../domain/services/inboundMessage/newTaskReservation';
import {
  ProcessInboundMessagesUseCase,
  type InboundMessageOutcome,
  type ProcessInboundMessagesResult,
} from '../../../domain/usecases/ProcessInboundMessagesUseCase';
import { ClaudeCliInboundTriageRepository } from '../../repositories/ClaudeCliInboundTriageRepository';
import { ClaudeCliInboundWorkNeedGateRepository } from '../../repositories/ClaudeCliInboundWorkNeedGateRepository';
import { NodeFileInboundWorkNeedGateDecisionLog } from '../../repositories/NodeFileInboundWorkNeedGateDecisionLog';
import { NodeFileInboundWorkNeedGateSkippedMessageLog } from '../../repositories/NodeFileInboundWorkNeedGateSkippedMessageLog';
import { readInboundWorkNeedGateDutiesText } from '../../repositories/NodeFileInboundWorkNeedGateDuties';
import { OauthTokenSelectForTriage } from '../../repositories/OauthTokenSelectForTriage';
import { resolveTokenListJsonPath } from '../handlers/OauthTokenSelectHandler';
import { loadConfigFile } from './projectConfig';
import { inboundAssigneeLoginOf } from './inboundAssigneeLogin';
import { GhCliInboundTaskRepository } from '../../repositories/GhCliInboundTaskRepository';
import { NodeFileInboundProcessedStateRepository } from '../../repositories/NodeFileInboundProcessedStateRepository';
import { NodeFileInboundServeStateRepository } from '../../repositories/NodeFileInboundServeStateRepository';
import type { InboundServeStateRepository } from '../../../domain/usecases/adapter-interfaces/InboundServeStateRepository';
import {
  readInboundMailboxAddress,
  readInboundOwnMailboxDomains,
} from './inboundOperations';
import type { InboundMessageStatusWakeUseCase } from '../../../domain/usecases/InboundMessageStatusWakeUseCase';
import { NodeFileInboundCommentLock } from '../../repositories/NodeFileInboundCommentLock';

export type IngestInboundMessagesOptions = {
  configFilePath: string;
  projectCode: string;
  messagesFilePath: string;
  tokenConfigFilePath?: string;
};

export const ingestExitCodeOf = (
  outcomes: ReadonlyArray<{ outcome: string }>,
): 0 | 1 | 3 =>
  outcomes.some((outcome) => outcome.outcome === 'failed')
    ? 1
    : outcomes.some(
          (outcome) =>
            outcome.outcome === 'rateLimited' ||
            outcome.outcome === 'searchRateLimited',
        )
      ? 3
      : outcomes.some((outcome) => outcome.outcome === 'unjudged')
        ? 1
        : 0;

export const ingestInboundMessages = async (
  options: IngestInboundMessagesOptions,
  commandRunner: LocalCommandRunner,
  processedStateRepository?: InboundProcessedStateRepository,
  reservationRepository?: InboundServeStateRepository,
  inboundStatusWake?: Pick<
    InboundMessageStatusWakeUseCase,
    'run' | 'retryPending'
  >,
  recordBeforeMark?: (
    messageOutcomes: readonly InboundMessageOutcome[],
  ) => Promise<void>,
): Promise<
  ProcessInboundMessagesResult & {
    failedCount: number;
  }
> => {
  const configDocument: unknown = YAML.parse(
    fs.readFileSync(options.configFilePath, 'utf8'),
  );
  const managerLogin =
    typeof configDocument === 'object' &&
    configDocument !== null &&
    'manager' in configDocument
      ? inboundAssigneeLoginOf(configDocument.manager)
      : inboundAssigneeLoginOf(undefined);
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
  const reservationFilePath =
    serveConfig?.stateFilePath ??
    `${config.stateFilePath}.new-task-reservations.json`;
  const reservationFileExists = fs.existsSync(reservationFilePath);
  const shouldPersistReservations =
    reservationRepository !== undefined ||
    reservationFileExists ||
    serveConfig === null;
  const stateRepository =
    reservationRepository ??
    (shouldPersistReservations
      ? new NodeFileInboundServeStateRepository(reservationFilePath)
      : null);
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
  if (inboundStatusWake !== undefined) {
    try {
      await inboundStatusWake.retryPending();
    } catch (error) {
      process.stderr.write(
        `pending Status moves could not be retried: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
  const useCase = new ProcessInboundMessagesUseCase({
    commentLock: new NodeFileInboundCommentLock(
      `${config.stateFilePath}.comment-locks`,
    ),
    ownMailboxAddresses: [
      readInboundMailboxAddress(options.configFilePath),
    ].filter((address): address is string => address !== undefined),
    skippedMessageLog: new NodeFileInboundWorkNeedGateSkippedMessageLog(
      config.stateFilePath,
    ),
    counterpartyKeyRules: config.counterpartyKeyRules,
    triageRepository: new ClaudeCliInboundTriageRepository(
      commandRunner,
      new OauthTokenSelectForTriage(tokenListJsonPath),
    ),
    taskRepository: new GhCliInboundTaskRepository(commandRunner, managerLogin),
    processedStateRepository:
      processedStateRepository ??
      new NodeFileInboundProcessedStateRepository(config.stateFilePath),
    ...(config.workNeedGate === undefined
      ? {}
      : {
          workNeedGate: {
            repository: new ClaudeCliInboundWorkNeedGateRepository(
              commandRunner,
              new OauthTokenSelectForTriage(tokenListJsonPath),
            ),
            config: config.workNeedGate,
            readDutiesText: () =>
              readInboundWorkNeedGateDutiesText(
                config.workNeedGate?.skillsDirectoryPath ?? '',
              ),
            decisionLog: new NodeFileInboundWorkNeedGateDecisionLog(
              config.stateFilePath,
            ),
          },
        }),
    ...(inboundStatusWake === undefined ? {} : { inboundStatusWake }),
    threadIdOfRfcMessageId: async () => {
      throw new Error('RFC Message-ID thread lookup is unavailable');
    },
  });
  let reservationState =
    stateRepository?.load().recentNewTaskCreatedAtIso ?? [];
  const reservations: string[] = [];
  const reserveNewTask = (): boolean => {
    const nowIso = new Date().toISOString();
    const maximum = project.maxNewTasksPer10Minutes ?? 5;
    if (stateRepository === null) {
      const reservation = reserveNewTaskSlot(reservationState, nowIso, maximum);
      reservationState = reservation.reservations;
      if (reservation.reserved) reservations.push(nowIso);
      return reservation.reserved;
    }
    let reservation: ReturnType<typeof reserveNewTaskSlot> | undefined;
    const nextState = stateRepository.update((current) => {
      const result = reserveNewTaskSlot(
        current.recentNewTaskCreatedAtIso,
        nowIso,
        maximum,
      );
      reservation = result;
      return { recentNewTaskCreatedAtIso: result.reservations };
    });
    reservationState = nextState.recentNewTaskCreatedAtIso;
    if (reservation === undefined) throw new Error('reservation is missing');
    if (reservation.reserved) reservations.push(nowIso);
    return reservation.reserved;
  };
  const releaseNewTaskReservation = (): void => {
    const reservationIso = reservations.pop();
    if (reservationIso === undefined) return;
    if (stateRepository === null) {
      const nextReservations = releaseNewTaskSlot(
        reservationState,
        reservationIso,
      );
      if (nextReservations === reservationState) return;
      reservationState = nextReservations;
      return;
    }
    const nextState = stateRepository.update((current) => ({
      recentNewTaskCreatedAtIso: releaseNewTaskSlot(
        current.recentNewTaskCreatedAtIso,
        reservationIso,
      ),
    }));
    reservationState = nextState.recentNewTaskCreatedAtIso;
  };
  const owedLabelStateRepository =
    serveConfig === null ? null : stateRepository;
  const recordOwedGmailLabels =
    serveConfig === null || owedLabelStateRepository === null
      ? undefined
      : (
          messageKey: string,
          messageOutcomes: readonly InboundMessageOutcome[],
        ): void => {
          if (!messageKey.startsWith('gmail:')) return;
          const messageId = messageKey.slice('gmail:'.length);
          const labelNames = messageOutcomes.flatMap(({ outcome }) => {
            const labelName = gmailLabelNameForOutcome(
              outcome,
              serveConfig.gmail.receivedLabelNames,
            );
            return labelName === null ? [] : [labelName];
          });
          if (labelNames.length === 0) return;
          const firstFailedAtIso = new Date().toISOString();
          owedLabelStateRepository.update((current) => {
            let pending = current.gmailPendingLabels ?? [];
            for (const labelName of labelNames) {
              pending = [
                ...pending.filter(
                  (entry) =>
                    !(
                      entry.messageId === messageId &&
                      entry.labelName === labelName
                    ),
                ),
                { messageId, labelName, firstFailedAtIso },
              ];
            }
            return { gmailPendingLabels: pending };
          });
        };
  const mailboxDomain =
    serveConfig === null || serveConfig === undefined
      ? null
      : domainOfAddress(serveConfig.gmail.mailboxAddress);
  const result = await useCase.execute({
    project,
    triageModel: config.triageModel,
    criteriaText,
    messages,
    reserveNewTask,
    releaseNewTaskReservation,
    onBeforeProcessedMark: async (messageKey, messageOutcomes) => {
      await recordBeforeMark?.(messageOutcomes);
      recordOwedGmailLabels?.(messageKey, messageOutcomes);
    },
    ownDomains: mailboxDomain === null ? [] : [mailboxDomain],
    ownMailboxDomains: readInboundOwnMailboxDomains(options.configFilePath),
  });
  return {
    ...result,
    failedCount: result.outcomes.filter(
      (outcome) => outcome.outcome === 'failed',
    ).length,
  };
};
