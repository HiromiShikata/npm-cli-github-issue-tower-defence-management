import {
  consoleOperationKindParse,
  consoleOperationValueFieldNames,
  consoleOperationValueParse,
} from '../../domain/consoleOperation';
import type { ConsoleOperation } from '../../domain/consoleOperation';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export const parseConsoleOperationRequestBody = (
  body: string,
): ConsoleOperation | null => {
  let raw: unknown;
  try {
    raw = JSON.parse(body) as unknown;
  } catch {
    return null;
  }
  if (
    !isRecord(raw) ||
    typeof raw.operationId !== 'string' ||
    raw.operationId.trim() === ''
  )
    return null;
  if (
    typeof raw.kind !== 'string' ||
    (raw.projectItemId !== null && typeof raw.projectItemId !== 'string') ||
    (typeof raw.projectItemId === 'string' && raw.projectItemId.trim() === '')
  )
    return null;
  const parsedKind = consoleOperationKindParse(raw.kind);
  if (parsedKind.kind !== 'parsed') return null;
  if (!isRecord(raw.value) || raw.value.kind !== parsedKind.operationKind)
    return null;
  const fieldNames = consoleOperationValueFieldNames[parsedKind.operationKind];
  if (
    Object.keys(raw.value).some(
      (field) => field !== 'kind' && !fieldNames.includes(field),
    )
  )
    return null;
  const parsedValue = consoleOperationValueParse(raw.value);
  if (parsedValue.kind === 'invalid') return null;
  return {
    operationId: raw.operationId,
    kind: parsedKind.operationKind,
    projectItemId: raw.projectItemId,
    value: parsedValue.value,
  };
};
