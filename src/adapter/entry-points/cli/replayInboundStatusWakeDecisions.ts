import { InboundMessage } from '../../../domain/entities/inboundMessage/InboundMessage';
import { Issue } from '../../../domain/entities/Issue';
import {
  AWAITING_OWNER_STATUS_NAME,
  AWAITING_QUALITY_CHECK_STATUS_NAME,
  TODO_STATUS_NAME,
} from '../../../domain/entities/WorkflowStatus';
import {
  inboundStatusWakeDecisionOf,
  PersonToUsJudgement,
} from '../../../domain/services/inboundMessage/inboundStatusWakeTrigger';
import { personToUsJudgementOf } from '../../../domain/services/inboundMessage/inboundWorkNeedGate';

export type InboundStatusWakeReplayLine = {
  message: InboundMessage;
  personToUs: PersonToUsJudgement;
  commentedAt: Date;
  issue: {
    status: string | null;
    statusEnteredAtIso: string | null;
    isClosed: boolean;
    isPr: boolean;
    dependedIssueUrls: string[];
  };
};

export type InboundStatusWakeReplayConfig = {
  ownerSenderIds: readonly string[];
  ownMailboxDomains: readonly string[];
  targetStatusNames: readonly string[];
};

export const DEFAULT_INBOUND_STATUS_WAKE_TARGET_STATUS_NAMES: readonly string[] =
  [
    TODO_STATUS_NAME,
    AWAITING_OWNER_STATUS_NAME,
    AWAITING_QUALITY_CHECK_STATUS_NAME,
  ];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const requiredString = (
  record: Record<string, unknown>,
  key: string,
  path: string,
): string => {
  const value = record[key];
  if (typeof value !== 'string')
    throw new Error(`replay line: ${path}.${key} must be a string`);
  return value;
};

const requiredBoolean = (
  record: Record<string, unknown>,
  key: string,
  path: string,
): boolean => {
  const value = record[key];
  if (typeof value !== 'boolean')
    throw new Error(`replay line: ${path}.${key} must be a boolean`);
  return value;
};

const optionalBoolean = (
  record: Record<string, unknown>,
  key: string,
): boolean | undefined => {
  const value = record[key];
  return typeof value === 'boolean' ? value : undefined;
};

const optionalString = (
  record: Record<string, unknown>,
  key: string,
): string | undefined => {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
};

const parseReplayLine = (text: string): InboundStatusWakeReplayLine => {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error('replay line is not a JSON object');
  const messageRecord = parsed.message;
  const issueRecord = parsed.issue;
  if (!isRecord(messageRecord) || !isRecord(issueRecord))
    throw new Error('replay line needs message and issue objects');
  const personToUsValue = personToUsOfReplayLine(parsed);
  const commentedAtIso = requiredString(
    parsed,
    'commentedAtIso',
    'replay line',
  );
  if (Number.isNaN(Date.parse(commentedAtIso)))
    throw new Error('replay line: commentedAtIso must be an ISO time');
  const dependedValue = issueRecord.dependedIssueUrls;
  if (
    !Array.isArray(dependedValue) ||
    !dependedValue.every((value) => typeof value === 'string')
  )
    throw new Error('replay line: issue.dependedIssueUrls must be strings');
  const channelValue = requiredString(messageRecord, 'channel', 'message');
  if (
    channelValue !== 'gmail' &&
    channelValue !== 'chat' &&
    channelValue !== 'slack'
  )
    throw new Error(
      'replay line: message.channel must be gmail, chat or slack',
    );
  const originValue = messageRecord.origin;
  if (originValue !== undefined && originValue !== 'calendarDecline')
    throw new Error(
      'replay line: message.origin must be calendarDecline or absent',
    );
  const statusEnteredAtValue = issueRecord.statusEnteredAtIso;
  if (statusEnteredAtValue !== null && typeof statusEnteredAtValue !== 'string')
    throw new Error(
      'replay line: issue.statusEnteredAtIso must be a string or null',
    );
  const statusValue = issueRecord.status;
  if (statusValue !== null && typeof statusValue !== 'string')
    throw new Error('replay line: issue.status must be a string or null');
  return {
    message: {
      messageId: requiredString(messageRecord, 'messageId', 'message'),
      channel: channelValue,
      conversationId: requiredString(
        messageRecord,
        'conversationId',
        'message',
      ),
      senderAddress: requiredString(messageRecord, 'senderAddress', 'message'),
      senderDisplayName:
        optionalString(messageRecord, 'senderDisplayName') ?? null,
      sentAtIso: requiredString(messageRecord, 'sentAtIso', 'message'),
      subject: requiredString(messageRecord, 'subject', 'message'),
      body: requiredString(messageRecord, 'body', 'message'),
      labelIds: [],
      isSentByMailbox: requiredBoolean(
        messageRecord,
        'isSentByMailbox',
        'message',
      ),
      hasSenderUnsubscribeHeader: optionalBoolean(
        messageRecord,
        'hasSenderUnsubscribeHeader',
      ),
      originalHeaderText: optionalString(messageRecord, 'originalHeaderText'),
      origin: originValue === 'calendarDecline' ? 'calendarDecline' : undefined,
    },
    personToUs: personToUsValue,
    commentedAt: new Date(commentedAtIso),
    issue: {
      status: statusValue,
      statusEnteredAtIso: statusEnteredAtValue,
      isClosed: requiredBoolean(issueRecord, 'isClosed', 'issue'),
      isPr: requiredBoolean(issueRecord, 'isPr', 'issue'),
      dependedIssueUrls: dependedValue,
    },
  };
};

const issueOf = (line: InboundStatusWakeReplayLine['issue']): Issue => ({
  nameWithOwner: '',
  number: 0,
  title: '',
  state: line.isClosed ? 'CLOSED' : 'OPEN',
  status: line.status,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: line.dependedIssueUrls,
  completionDate50PercentConfidence: null,
  url: '',
  assignees: [],
  labels: [],
  org: '',
  repo: '',
  body: '',
  itemId: '',
  isPr: line.isPr,
  isInProgress: false,
  isClosed: line.isClosed,
  createdAt: new Date(0),
  author: '',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  statusEnteredAt:
    line.statusEnteredAtIso === null ? null : new Date(line.statusEnteredAtIso),
});

export const inboundStatusWakeDecisionOfReplayLine = (
  line: InboundStatusWakeReplayLine,
  config: InboundStatusWakeReplayConfig,
): { messageId: string; decision: 'wake' | 'skip'; reason: string | null } => {
  const decision = inboundStatusWakeDecisionOf({
    issue: issueOf(line.issue),
    targetStatusNames: config.targetStatusNames,
    message: line.message,
    ownerSenderIds: config.ownerSenderIds,
    ownMailboxDomains: config.ownMailboxDomains,
    personToUs: line.personToUs,
    commentedAt: line.commentedAt,
  });
  return decision.kind === 'wake'
    ? { messageId: line.message.messageId, decision: 'wake', reason: null }
    : {
        messageId: line.message.messageId,
        decision: 'skip',
        reason: decision.reason,
      };
};

export const replayInboundStatusWakeDecisionLines = (
  jsonLinesText: string,
  config: InboundStatusWakeReplayConfig,
): string[] =>
  jsonLinesText
    .split('\n')
    .filter((text) => text.trim() !== '')
    .map((text) =>
      JSON.stringify(
        inboundStatusWakeDecisionOfReplayLine(parseReplayLine(text), config),
      ),
    );

const personToUsOfReplayLine = (
  parsed: Record<string, unknown>,
): PersonToUsJudgement => {
  const gate = parsed.gate;
  if (gate !== undefined) {
    if (!isRecord(gate) || typeof gate.workNeeded !== 'boolean')
      throw new Error('replay line: gate needs a boolean workNeeded');
    const categoryValue = gate.category;
    if (
      categoryValue !== undefined &&
      categoryValue !== 'record' &&
      categoryValue !== 'ignore'
    )
      throw new Error('replay line: gate.category must be record or ignore');
    const category: 'record' | 'ignore' | undefined =
      categoryValue === 'record' || categoryValue === 'ignore'
        ? categoryValue
        : undefined;
    if (
      gate.writtenByPerson !== undefined &&
      typeof gate.writtenByPerson !== 'boolean'
    )
      throw new Error('replay line: gate.writtenByPerson must be a boolean');
    return personToUsJudgementOf({
      workNeeded: gate.workNeeded,
      category,
      writtenByPerson: optionalBoolean(gate, 'writtenByPerson'),
    });
  }
  const personToUs = parsed.personToUs;
  if (personToUs !== true && personToUs !== false && personToUs !== null)
    throw new Error('replay line: personToUs must be true, false or null');
  return personToUs;
};
