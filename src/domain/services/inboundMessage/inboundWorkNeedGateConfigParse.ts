import type { InboundWorkNeedGateConfig } from '../../entities/inboundMessage/InboundWorkNeedGateConfig';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const requiredString = (
  value: Record<string, unknown>,
  key: string,
): string => {
  const item = value[key];
  if (typeof item !== 'string' || item.trim() === '')
    throw new Error(
      `inboundMessageIngest.workNeedGate.${key} must be a non-empty string`,
    );
  return item;
};

export const parseInboundWorkNeedGateConfig = (
  raw: unknown,
): InboundWorkNeedGateConfig | null => {
  if (raw === undefined || raw === null) return null;
  if (!isRecord(raw))
    throw new Error('inboundMessageIngest.workNeedGate must be an object');
  return {
    model: requiredString(raw, 'model'),
    dutiesFilePath: requiredString(raw, 'dutiesFilePath'),
    userPromptTemplateFilePath: requiredString(
      raw,
      'userPromptTemplateFilePath',
    ),
  };
};
