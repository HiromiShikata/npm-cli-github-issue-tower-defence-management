import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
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
    if (outcome.outcome === 'ignored')
      records.push({
        recordedAtIso: input.recordedAtIso,
        category: 'ignore',
        issueUrl: null,
        message: cappedMessage,
      });
    else if (outcome.outcome === 'recorded')
      records.push({
        recordedAtIso: input.recordedAtIso,
        category: 'record',
        issueUrl: outcome.issueUrl,
        message: cappedMessage,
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
      });
    else if (outcome.outcome === 'recordedToNoticeBatch')
      records.push({
        recordedAtIso: input.recordedAtIso,
        category: 'action',
        issueUrl: outcome.issueUrl,
        noticeBatch: true,
        message: cappedMessage,
      });
    else if (outcome.outcome === 'threadMatchedNotWoken')
      records.push({
        recordedAtIso: input.recordedAtIso,
        category: outcome.category,
        issueUrl: outcome.issueUrl,
        message: cappedMessage,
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
      });
    else if (outcome.outcome === 'ownerReplyTaskRouted')
      records.push({
        recordedAtIso: input.recordedAtIso,
        category: 'action',
        issueUrl: outcome.ownerReplyIssueUrl,
        message: cappedMessage,
      });
  }
  return records;
};
export const inboundWakePendingOf = (input: {
  outcomes: InboundMessageOutcome[];
  recordedAtIso: string;
}): InboundWakePending[] =>
  input.outcomes.flatMap((outcome) => {
    if (
      outcome.outcome === 'actionOnExistingTask' ||
      outcome.outcome === 'threadMatchedWoken'
    )
      return [
        { issueUrl: outcome.issueUrl, recordedAtIso: input.recordedAtIso },
      ];
    if (outcome.outcome === 'ownerReplyTaskRouted')
      return [
        {
          issueUrl: outcome.ownerReplyIssueUrl,
          recordedAtIso: input.recordedAtIso,
        },
      ];
    return [];
  });
