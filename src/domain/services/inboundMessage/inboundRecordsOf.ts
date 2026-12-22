import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';
import type {
  InboundTriageRecord,
  InboundWakePending,
} from '../../entities/inboundMessage/InboundTriageRecord';
import type { InboundMessageOutcome } from '../../usecases/ProcessInboundMessagesUseCase';
import { inboundMessageKeyOf } from './inboundTaskComment';
export const INBOUND_RECORD_BODY_MAX_CHARS = 4000;
export const inboundTriageRecordsOf = (input: {
  outcomes: InboundMessageOutcome[];
  messages: InboundMessage[];
  recordedAtIso: string;
  candidatesByMessageKey?: ReadonlyMap<string, readonly CandidateTask[]>;
}): InboundTriageRecord[] => {
  const messages = new Map(
    input.messages.map((message) => [inboundMessageKeyOf(message), message]),
  );
  const records: InboundTriageRecord[] = [];
  for (const outcome of input.outcomes) {
    const message = messages.get(outcome.messageKey);
    if (!message) continue;
    const cappedMessage = {
      ...message,
      body: message.body.slice(0, INBOUND_RECORD_BODY_MAX_CHARS),
    };
    const candidates = input.candidatesByMessageKey
      ?.get(outcome.messageKey)
      ?.map((candidate) => ({
        issueUrl: candidate.issueUrl,
        title: candidate.title.slice(0, 120),
        hostnames: candidate.activity?.hostnames ?? [],
        connectedToSenderDomain:
          candidate.activity?.connectedToSenderDomain ?? false,
      }));
    const candidateFields = candidates === undefined ? {} : { candidates };
    if (outcome.outcome === 'ignored')
      records.push({
        recordedAtIso: input.recordedAtIso,
        category: 'ignore',
        issueUrl: null,
        message: cappedMessage,
        ...candidateFields,
      });
    else if (outcome.outcome === 'recorded')
      records.push({
        recordedAtIso: input.recordedAtIso,
        category: 'record',
        issueUrl: outcome.issueUrl,
        message: cappedMessage,
        ...candidateFields,
      });
    else if (
      outcome.outcome === 'recordedWithoutDestination' ||
      outcome.outcome === 'recordedToDigest'
    )
      records.push({
        recordedAtIso: input.recordedAtIso,
        category: 'record',
        issueUrl: null,
        message: cappedMessage,
        ...candidateFields,
      });
    else if (outcome.outcome === 'threadMatchedNotWoken')
      records.push({
        recordedAtIso: input.recordedAtIso,
        category: outcome.category,
        issueUrl: outcome.issueUrl,
        message: cappedMessage,
        ...candidateFields,
      });
    else if (
      outcome.outcome === 'actionOnExistingTask' ||
      outcome.outcome === 'taskCreated' ||
      outcome.outcome === 'threadMatchedWoken'
    )
      records.push({
        recordedAtIso: input.recordedAtIso,
        category: 'action',
        issueUrl: outcome.issueUrl,
        message: cappedMessage,
        ...candidateFields,
      });
    else if (outcome.outcome === 'ownerReplyTaskRouted')
      records.push({
        recordedAtIso: input.recordedAtIso,
        category: 'action',
        issueUrl: outcome.ownerReplyIssueUrl,
        message: cappedMessage,
        ...candidateFields,
      });
  }
  return records;
};
export const inboundWakePendingOf = (input: {
  outcomes: InboundMessageOutcome[];
  messages?: InboundMessage[];
  recordedAtIso: string;
}): InboundWakePending[] => {
  const messages = new Map(
    (input.messages ?? []).map((message) => [
      inboundMessageKeyOf(message),
      message,
    ]),
  );
  const ownerReplyTasksCreatedInRun = new Set(
    input.outcomes.flatMap((outcome) =>
      outcome.outcome === 'ownerReplyTaskRouted' &&
      outcome.createdOwnerReplyTask
        ? [outcome.ownerReplyIssueUrl]
        : [],
    ),
  );
  return input.outcomes.flatMap((outcome): InboundWakePending[] => {
    const message = messages.get(outcome.messageKey);
    const messageSource = message
      ? { channel: message.channel, messageId: message.messageId }
      : undefined;
    if (
      outcome.outcome === 'actionOnExistingTask' ||
      outcome.outcome === 'threadMatchedWoken'
    )
      return [
        {
          issueUrl: outcome.issueUrl,
          recordedAtIso: input.recordedAtIso,
          reason: outcome.outcome,
          ...(messageSource === undefined ? {} : { messageSource }),
        },
      ];
    if (
      outcome.outcome === 'ownerReplyTaskRouted' &&
      !ownerReplyTasksCreatedInRun.has(outcome.ownerReplyIssueUrl)
    )
      return [
        {
          issueUrl: outcome.ownerReplyIssueUrl,
          recordedAtIso: input.recordedAtIso,
          reason: 'ownerReplyTaskRouted',
          ...(messageSource === undefined ? {} : { messageSource }),
        },
      ];
    return [];
  });
};
