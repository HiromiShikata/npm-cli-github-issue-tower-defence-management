export const INBOUND_WORK_NEED_GATE_BASE_SYSTEM_PROMPT =
  'You decide whether an inbound message needs work. Output only the JSON object requested by the user, with no prose and no code fence.';
export const INBOUND_WORK_NEED_GATE_BODY_MAX_CHARACTERS = 2000;

export type InboundWorkNeedGateJudgement = {
  workNeeded: boolean;
  duty: string;
  reason: string;
};

export type InboundWorkNeedGateReply =
  | { ok: true; judgement: InboundWorkNeedGateJudgement }
  | { ok: false; error: string };

export const buildInboundWorkNeedGateSystemPrompt = (duties: string): string =>
  `${INBOUND_WORK_NEED_GATE_BASE_SYSTEM_PROMPT}\n\n会社の仕事の一覧（スキル名: 読み込む条件）: \n${duties}`;

export const buildInboundWorkNeedGateUserPrompt = (
  template: string,
  message: { sender: string; subject: string; body: string },
): string => {
  const values: Record<string, string> = {
    sender: message.sender,
    subject: message.subject,
    body: [...message.body]
      .slice(0, INBOUND_WORK_NEED_GATE_BODY_MAX_CHARACTERS)
      .join(''),
  };
  return template.replace(
    /\{(sender|subject|body)\}/g,
    (_match, key: string) => values[key],
  );
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const parseInboundWorkNeedGateReply = (
  text: string,
): InboundWorkNeedGateReply => {
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      !isRecord(parsed) ||
      typeof parsed.workNeeded !== 'boolean' ||
      typeof parsed.duty !== 'string' ||
      typeof parsed.reason !== 'string'
    )
      return { ok: false, error: 'gate reply has invalid fields' };
    return {
      ok: true,
      judgement: {
        workNeeded: parsed.workNeeded,
        duty: parsed.duty,
        reason: parsed.reason,
      },
    };
  } catch {
    return { ok: false, error: 'gate reply is not JSON' };
  }
};
