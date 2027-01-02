import type * as http from 'node:http';
import {
  CLIENT_DIAGNOSTIC_COUNT_FIELD_MAX,
  CLIENT_DIAGNOSTIC_ENVELOPE_FIELD_MAX_LENGTH,
  CLIENT_DIAGNOSTIC_EVENT_TYPES,
  CLIENT_DIAGNOSTIC_FIELD_NAMES,
  CLIENT_DIAGNOSTIC_LIST_HYDRATION_PHASES,
  CLIENT_DIAGNOSTIC_MEDIA_LOAD_FAILURE_CAUSES,
  CLIENT_DIAGNOSTIC_MAX_ACTION_IDS,
  CLIENT_DIAGNOSTIC_MAX_BODY_BYTES,
  CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST,
  CLIENT_DIAGNOSTIC_MAX_REQUEST_BODY_BYTES,
  CLIENT_DIAGNOSTIC_SOURCES,
  CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH,
  CLIENT_DIAGNOSTICS_REQUEST_PATH,
  type ClientDiagnosticFieldName,
  type ClientDiagnosticSource,
  type ClientDiagnosticType,
} from './ui/src/features/console/logic/clientDiagnosticsContract';

export {
  CLIENT_DIAGNOSTIC_COUNT_FIELD_MAX,
  CLIENT_DIAGNOSTIC_EVENT_TYPES,
  CLIENT_DIAGNOSTIC_MAX_ACTION_IDS,
  CLIENT_DIAGNOSTIC_MAX_BODY_BYTES,
  CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST,
  CLIENT_DIAGNOSTIC_MAX_REQUEST_BODY_BYTES,
  CLIENT_DIAGNOSTIC_SOURCES,
  CLIENT_DIAGNOSTICS_REQUEST_PATH,
  type ClientDiagnosticSource,
  type ClientDiagnosticType,
};

export const CLIENT_DIAGNOSTICS_LOG_TAG = '[console-client-diagnostic]';
const MAX_USER_AGENT_LENGTH = 200;

export type ClientDiagnosticEventType = ClientDiagnosticType;

export type ClientDiagnosticEvent = {
  type: ClientDiagnosticEventType;
} & Record<string, unknown>;

type FieldKind =
  | 'string'
  | 'mediaLoadFailureCause'
  | 'count'
  | 'source'
  | 'stringList'
  | 'boolean'
  | 'object'
  | 'hydrationPhase';
const FIELD_SPECS: Record<
  ClientDiagnosticFieldName,
  { kind: FieldKind; maxLength: number; required?: boolean }
> = {
  at: {
    kind: 'string',
    maxLength: CLIENT_DIAGNOSTIC_ENVELOPE_FIELD_MAX_LENGTH.at,
    required: true,
  },
  pageLoadId: {
    kind: 'string',
    maxLength: CLIENT_DIAGNOSTIC_ENVELOPE_FIELD_MAX_LENGTH.pageLoadId,
    required: true,
  },
  bundleVersion: {
    kind: 'string',
    maxLength: CLIENT_DIAGNOSTIC_ENVELOPE_FIELD_MAX_LENGTH.bundleVersion,
    required: true,
  },
  actionId: {
    kind: 'string',
    maxLength: CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH.actionId,
  },
  apiPath: {
    kind: 'string',
    maxLength: CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH.apiPath,
  },
  requestBody: { kind: 'object', maxLength: 0 },
  projectItemId: {
    kind: 'string',
    maxLength: CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH.projectItemId,
  },
  issueNumber: {
    kind: 'count',
    maxLength: CLIENT_DIAGNOSTIC_COUNT_FIELD_MAX.issueNumber,
  },
  pendingCount: {
    kind: 'count',
    maxLength: CLIENT_DIAGNOSTIC_COUNT_FIELD_MAX.pendingCount,
  },
  failedCount: {
    kind: 'count',
    maxLength: CLIENT_DIAGNOSTIC_COUNT_FIELD_MAX.failedCount,
  },
  legacyCount: {
    kind: 'count',
    maxLength: CLIENT_DIAGNOSTIC_COUNT_FIELD_MAX.legacyCount,
  },
  presentInQueue: { kind: 'boolean', maxLength: 0 },
  source: { kind: 'source', maxLength: 0 },
  reason: {
    kind: 'string',
    maxLength: CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH.reason,
  },
  to: { kind: 'string', maxLength: 16 },
  errorName: {
    kind: 'string',
    maxLength: CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH.errorName,
  },
  errorMessage: {
    kind: 'string',
    maxLength: CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH.errorMessage,
  },
  origin: { kind: 'string', maxLength: 300 },
  storageCreated: { kind: 'boolean', maxLength: 0 },
  storagePersisted: { kind: 'boolean', maxLength: 0 },
  mediaKind: { kind: 'string', maxLength: 16 },
  cacheHit: { kind: 'boolean', maxLength: 0 },
  elapsedMs: {
    kind: 'count',
    maxLength: CLIENT_DIAGNOSTIC_COUNT_FIELD_MAX.elapsedMs,
  },
  actionIds: {
    kind: 'stringList',
    maxLength: CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH.actionId,
  },
  phase: { kind: 'hydrationPhase', maxLength: 0 },
  storedRevisionPresent: { kind: 'boolean', maxLength: 0 },
  activeTab: {
    kind: 'string',
    maxLength: CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH.activeTab,
  },
  surface: {
    kind: 'string',
    maxLength: CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH.surface,
  },
  outcome: {
    kind: 'string',
    maxLength: CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH.outcome,
  },
  hiddenMs: {
    kind: 'count',
    maxLength: CLIENT_DIAGNOSTIC_COUNT_FIELD_MAX.hiddenMs,
  },
  online: { kind: 'boolean', maxLength: 0 },
  cause: { kind: 'mediaLoadFailureCause', maxLength: 32 },
  httpStatus: {
    kind: 'count',
    maxLength: CLIENT_DIAGNOSTIC_COUNT_FIELD_MAX.httpStatus,
  },
  attempts: {
    kind: 'count',
    maxLength: CLIENT_DIAGNOSTIC_COUNT_FIELD_MAX.attempts,
  },
  failureDurationMs: { kind: 'count', maxLength: 2_592_000_000 },
};

export type ClientDiagnosticBatchParseResult =
  { ok: true; events: ClientDiagnosticEvent[] } | { ok: false; error: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const hasOwnField = (key: string): boolean =>
  CLIENT_DIAGNOSTIC_FIELD_NAMES.some((name) => name === key) &&
  Object.hasOwn(FIELD_SPECS, key);

const isEventType = (value: unknown): value is ClientDiagnosticEventType =>
  CLIENT_DIAGNOSTIC_EVENT_TYPES.some((type) => type === value);

const isSource = (value: unknown): value is ClientDiagnosticSource =>
  CLIENT_DIAGNOSTIC_SOURCES.some((source) => source === value);

const isHydrationPhase = (value: unknown): boolean =>
  CLIENT_DIAGNOSTIC_LIST_HYDRATION_PHASES.some((phase) => phase === value);

const PAGE_DISPLAY_TIMING_FIELDS = {
  surface: ['list', 'detail_body', 'detail_comments'],
  origin: ['page_open', 'row_press'],
  outcome: ['shown', 'left_before_shown'],
} as const;

const isPageDisplayTimingField = (
  field: keyof typeof PAGE_DISPLAY_TIMING_FIELDS,
  value: unknown,
): boolean =>
  typeof value === 'string' &&
  PAGE_DISPLAY_TIMING_FIELDS[field].some((allowed) => allowed === value);

const isCountInRange = (value: unknown, maxValue: number): boolean =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= maxValue;

const validateEvent = (
  raw: unknown,
  index: number,
):
  { ok: true; event: ClientDiagnosticEvent } | { ok: false; error: string } => {
  const where = `events[${index}]`;
  if (!isRecord(raw)) return { ok: false, error: `${where} must be an object` };
  const type = raw.type;
  if (!isEventType(type)) {
    return { ok: false, error: `${where}.type is not an allowed event type` };
  }
  const event: ClientDiagnosticEvent = { type };
  if (type === 'page_display_timing') {
    for (const field of ['surface', 'origin', 'outcome'] as const) {
      if (
        raw[field] !== undefined &&
        !isPageDisplayTimingField(field, raw[field])
      ) {
        return {
          ok: false,
          error: `${where}.${field} is not an allowed page display timing value`,
        };
      }
    }
  }
  for (const key of Object.keys(raw)) {
    if (key === 'type') continue;
    if (!hasOwnField(key)) {
      return { ok: false, error: `${where}.${key} is not an allowed field` };
    }
  }
  for (const [key, spec] of Object.entries(FIELD_SPECS)) {
    const value = raw[key];
    if (value === undefined) {
      if (spec.required)
        return { ok: false, error: `${where}.${key} is required` };
      continue;
    }
    if (key === 'cause' && value === null) {
      event[key] = null;
      continue;
    }
    if (key === 'storagePersisted' && value === null) continue;
    if (spec.kind === 'string') {
      if (
        typeof value !== 'string' ||
        value.length === 0 ||
        value.length > spec.maxLength
      ) {
        return {
          ok: false,
          error: `${where}.${key} must be a string of 1-${spec.maxLength} characters`,
        };
      }
    } else if (spec.kind === 'count') {
      if (!isCountInRange(value, spec.maxLength)) {
        return {
          ok: false,
          error: `${where}.${key} must be an integer from 0 to ${spec.maxLength}`,
        };
      }
    } else if (spec.kind === 'boolean') {
      if (typeof value !== 'boolean') {
        return { ok: false, error: `${where}.${key} must be a boolean` };
      }
    } else if (spec.kind === 'mediaLoadFailureCause') {
      if (
        typeof value !== 'string' ||
        !CLIENT_DIAGNOSTIC_MEDIA_LOAD_FAILURE_CAUSES.some(
          (cause) => cause === value,
        )
      ) {
        return {
          ok: false,
          error: `${where}.${key} is not an allowed media load failure cause`,
        };
      }
    } else if (spec.kind === 'source') {
      if (!isSource(value)) {
        return { ok: false, error: `${where}.${key} is not an allowed source` };
      }
    } else if (spec.kind === 'hydrationPhase') {
      if (!isHydrationPhase(value)) {
        return {
          ok: false,
          error: `${where}.${key} is not an allowed list hydration phase`,
        };
      }
    } else if (spec.kind === 'object') {
      if (!isRecord(value)) {
        return { ok: false, error: `${where}.${key} must be an object` };
      }
    } else {
      if (
        !Array.isArray(value) ||
        value.length > CLIENT_DIAGNOSTIC_MAX_ACTION_IDS ||
        value.some(
          (item) =>
            typeof item !== 'string' ||
            item.length === 0 ||
            item.length > spec.maxLength,
        )
      ) {
        return {
          ok: false,
          error: `${where}.${key} must be a list of at most ${CLIENT_DIAGNOSTIC_MAX_ACTION_IDS} strings of 1-${spec.maxLength} characters`,
        };
      }
    }
    event[key] = value;
  }
  return { ok: true, event };
};

export const parseClientDiagnosticBatch = (
  body: unknown,
): ClientDiagnosticBatchParseResult => {
  if (!isRecord(body)) return { ok: false, error: 'body must be an object' };
  for (const key of Object.keys(body)) {
    if (key !== 'events')
      return { ok: false, error: `${key} is not an allowed field` };
  }
  const events = body.events;
  if (!Array.isArray(events) || events.length === 0) {
    return { ok: false, error: 'events must be a non-empty array' };
  }
  if (events.length > CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST) {
    return {
      ok: false,
      error: `events must contain at most ${CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST} entries`,
    };
  }
  const parsed: ClientDiagnosticEvent[] = [];
  for (let index = 0; index < events.length; index += 1) {
    const result = validateEvent(events[index], index);
    if (!result.ok) return result;
    parsed.push(result.event);
  }
  return { ok: true, events: parsed };
};

const sanitizeUserAgent = (
  raw: string | string[] | undefined,
): string | null => {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined || value.length === 0) return null;
  return value.slice(0, MAX_USER_AGENT_LENGTH);
};

export const formatClientDiagnosticLogLine = (input: {
  receivedAt: string;
  userAgent: string | null;
  event: ClientDiagnosticEvent;
}): string =>
  `${CLIENT_DIAGNOSTICS_LOG_TAG} ${JSON.stringify({
    receivedAt: input.receivedAt,
    userAgent: input.userAgent,
    ...input.event,
  })}`;

export type ClientDiagnosticsHttpRequest = AsyncIterable<Uint8Array> & {
  headers: http.IncomingHttpHeaders;
};
export type ClientDiagnosticsHttpResponse = {
  writeHead: (statusCode: number, headers: Record<string, string>) => unknown;
  end: (body: string) => unknown;
};
type ClientMediaFailureReporter = (
  event: Record<string, unknown>,
) => Promise<void>;
const MEDIA_FAILURE_REPORTABLE_CAUSES = new Set([
  'not_found',
  'unsupported_format',
  'forbidden',
  'authentication',
]);
const MEDIA_FAILURE_UNKNOWN_CAUSE = 'unknown';
const MEDIA_FAILURE_PERSISTENT_CAUSES = new Set([
  'client_error',
  'upstream_error',
  'timeout',
  MEDIA_FAILURE_UNKNOWN_CAUSE,
]);
const MEDIA_FAILURE_PERSISTENCE_THRESHOLD_MILLISECONDS = 10 * 60 * 1000;
let configuredMediaFailureReporter: ClientMediaFailureReporter | undefined;

export const configureClientDiagnosticsMediaFailureReporter = (
  reporter: ClientMediaFailureReporter | null,
): void => {
  configuredMediaFailureReporter = reporter ?? undefined;
};

const sendResult = (
  response: ClientDiagnosticsHttpResponse,
  statusCode: number,
  body: unknown,
): void => {
  response.writeHead(statusCode, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
};

const readBoundedBody = async (
  request: ClientDiagnosticsHttpRequest,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> => {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.byteLength;
    if (total > CLIENT_DIAGNOSTIC_MAX_BODY_BYTES) {
      return {
        ok: false,
        error: `body must be at most ${CLIENT_DIAGNOSTIC_MAX_BODY_BYTES} bytes`,
      };
    }
    chunks.push(Buffer.from(chunk));
  }
  return { ok: true, text: Buffer.concat(chunks).toString('utf-8') };
};

export const handleClientDiagnosticsPost = async (
  request: ClientDiagnosticsHttpRequest,
  response: ClientDiagnosticsHttpResponse,
  writeLogLine: (line: string) => void = (line) => console.log(line),
  now: () => Date = () => new Date(),
  reportMediaFailure:
    ClientMediaFailureReporter | undefined = configuredMediaFailureReporter,
): Promise<void> => {
  const bodyResult = await readBoundedBody(request);
  if (!bodyResult.ok) {
    sendResult(response, 400, { error: bodyResult.error });
    return;
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(bodyResult.text);
  } catch {
    sendResult(response, 400, { error: 'body must be valid JSON' });
    return;
  }
  const batch = parseClientDiagnosticBatch(parsedJson);
  if (!batch.ok) {
    sendResult(response, 400, { error: batch.error });
    return;
  }
  const receivedAt = now().toISOString();
  const userAgent = sanitizeUserAgent(request.headers['user-agent']);
  for (const event of batch.events) {
    writeLogLine(
      formatClientDiagnosticLogLine({ receivedAt, userAgent, event }),
    );
    if (
      reportMediaFailure !== undefined &&
      event.type === 'media_load_failed'
    ) {
      const cause =
        typeof event.cause === 'string'
          ? event.cause
          : MEDIA_FAILURE_UNKNOWN_CAUSE;
      const persistentFailure =
        event.online === true &&
        MEDIA_FAILURE_PERSISTENT_CAUSES.has(cause) &&
        typeof event.failureDurationMs === 'number' &&
        event.failureDurationMs >=
          MEDIA_FAILURE_PERSISTENCE_THRESHOLD_MILLISECONDS;
      if (
        event.online === true &&
        (MEDIA_FAILURE_REPORTABLE_CAUSES.has(cause) || persistentFailure)
      ) {
        try {
          await reportMediaFailure(event);
        } catch (error) {
          console.error(
            '[console-client-diagnostic] failed to report media failure',
            error,
          );
        }
      }
    }
  }
  sendResult(response, 200, { ok: true, accepted: batch.events.length });
};
