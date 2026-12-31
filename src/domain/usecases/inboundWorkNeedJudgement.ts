import type {
  InboundDestination,
  InboundTriageJudgement,
} from '../entities/inboundMessage/InboundMessage';

export const judgementWithWorkNeed = (
  judgement: InboundTriageJudgement,
  gateWorkNeeded: boolean | null,
): InboundTriageJudgement => {
  if (gateWorkNeeded !== true) return judgement;
  if (judgement.category === 'ignore') {
    const destination = hasDestination(judgement)
      ? judgement.destination
      : undefined;
    return {
      messageId: judgement.messageId,
      category: 'action',
      destination:
        (destination?.kind === 'existingTask' ||
        destination?.kind === 'sameEventMessage')
          ? destination
          : { kind: 'newTask' },
    };
  }
  if (
    judgement.category === 'record' &&
    judgement.destination.kind === 'withoutDestination'
  )
    return {
      messageId: judgement.messageId,
      category: 'action',
      destination: { kind: 'newTask' },
    };
  return judgement;
};

const hasDestination = (
  judgement: InboundTriageJudgement,
): judgement is InboundTriageJudgement & { destination: InboundDestination } =>
  'destination' in judgement;
