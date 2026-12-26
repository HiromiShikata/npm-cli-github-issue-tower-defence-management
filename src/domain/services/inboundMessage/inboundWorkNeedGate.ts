export const INBOUND_WORK_NEED_GATE_BASE_SYSTEM_PROMPT =
  'You classify inbound messages. Output only the JSON object the user prompt asks for, with no prose and no code fence.';
export const INBOUND_WORK_NEED_GATE_BODY_MAX_CHARACTERS = 2000;
export const INBOUND_WORK_NEED_GATE_EXCLUDED_SKILL_NAMES: readonly string[] = [
  'suspicious-access-notification-triage',
];
export const INBOUND_WORK_NEED_GATE_USER_PROMPT_TEMPLATE =
  '次の連絡を読み、社内の誰か（志方様かエージェント）が、この連絡が届かなければ行わない作業をする必要があるかを判定してください。' +
  '会社の決まった仕事は、下の一覧（スキル名: 読み込む条件）にあります。' +
  '連絡がいずれかの仕事の条件に当たり、その仕事に新しい作業（記帳、登録、承諾、返信、判断、支払い、修正など）を生むときと、相手が返事や判断を待っているときは、作業が要ります。' +
  '社内の誰かの操作の結果として届いた連絡は、その操作の続きの作業（招待の承諾、支払いの記帳など）が残るときだけ作業が要り、操作が行われたことを確かめるだけの連絡（認証コード、ログインの知らせ、受付の控え）は作業が要りません。広告と案内も作業が要りません。ただし、会社が利用しているサービスの障害、緊急メンテナンス、機能の停止や対応終了の知らせは、広告と案内ではなく、使う側の対応を判断するため作業が要ります。\n' +
  'JSON だけを返してください: {"workNeeded": true か false, "duty": "当たる仕事のスキル名、返信待ちなら reply、なければ none", "reason": "60 文字以内の理由"}\n' +
  '送り主: {sender}\n件名: {subject}\n本文: {body}';

export type InboundWorkNeedGateDutySource = {
  name: string;
  description: string;
};

export type InboundWorkNeedGateJudgement = {
  workNeeded: boolean;
  duty: string;
  reason: string;
};

export type InboundWorkNeedGateReply =
  | { ok: true; judgement: InboundWorkNeedGateJudgement }
  | { ok: false; error: string };

export const buildInboundWorkNeedGateDuties = (
  sources: readonly InboundWorkNeedGateDutySource[],
): string =>
  sources
    .filter(
      (source) =>
        !INBOUND_WORK_NEED_GATE_EXCLUDED_SKILL_NAMES.includes(source.name),
    )
    .map((source) => `${source.name}: ${source.description}`)
    .join('\n');

export const buildInboundWorkNeedGateSystemPrompt = (
  duties: string,
  criteriaText: string,
): string =>
  `${INBOUND_WORK_NEED_GATE_BASE_SYSTEM_PROMPT}\n\n会社の仕事の一覧（スキル名: 読み込む条件）:\n${duties.trim()}\n\n受信メールの判定基準:\n${criteriaText.trim()}\n\nこの判定基準の action 項目に当たる連絡は、会社の仕事の一覧に当てはまる仕事がなくても作業が要ります。`;

export const buildInboundWorkNeedGateUserPrompt = (message: {
  sender: string;
  subject: string;
  body: string;
}): string => {
  const body = [...message.body]
    .slice(0, INBOUND_WORK_NEED_GATE_BODY_MAX_CHARACTERS)
    .join('');
  const values: Record<string, string> = {
    sender: message.sender,
    subject: message.subject,
    body,
  };
  return INBOUND_WORK_NEED_GATE_USER_PROMPT_TEMPLATE.replace(
    /\{(sender|subject|body)\}/g,
    (_match, key: string) => values[key],
  );
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const parseInboundWorkNeedGateReply = (
  text: string,
): InboundWorkNeedGateReply => {
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace < 0 || lastBrace < firstBrace)
    return { ok: false, error: 'gate reply is not JSON' };
  try {
    const parsed: unknown = JSON.parse(text.slice(firstBrace, lastBrace + 1));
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
