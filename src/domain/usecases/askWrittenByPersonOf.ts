import { InboundMessage } from '../entities/inboundMessage/InboundMessage';
import { PersonToUsJudgement } from '../services/inboundMessage/inboundStatusWakeTrigger';
import {
  buildInboundWorkNeedGateSystemPrompt,
  buildInboundWorkNeedGateUserPrompt,
  parseInboundWorkNeedGateReply,
} from '../services/inboundMessage/inboundWorkNeedGate';
import { InboundWorkNeedGateRepository } from './adapter-interfaces/InboundWorkNeedGateRepository';

export const askWrittenByPersonOf = async (params: {
  repository: InboundWorkNeedGateRepository;
  model: string;
  dutiesText: string;
  criteriaText: string;
  message: InboundMessage;
}): Promise<PersonToUsJudgement> => {
  if (params.dutiesText.trim() === '') return null;
  const run = await params.repository.judge({
    model: params.model,
    systemPrompt: buildInboundWorkNeedGateSystemPrompt(
      params.dutiesText,
      params.criteriaText,
    ),
    userPrompt: buildInboundWorkNeedGateUserPrompt({
      sender: params.message.senderAddress,
      subject: params.message.subject,
      body: params.message.body,
    }),
  });
  const parsed = parseInboundWorkNeedGateReply(run.text);
  if (!parsed.ok) return null;
  return parsed.judgement.writtenByPerson ?? null;
};
