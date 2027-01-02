import type {
  ConsoleDisplaySurface,
  ConsoleDisplayTimingOutcome,
} from '../lib/consoleDisplayTiming';
import {
  CLIENT_DIAGNOSTIC_COUNT_FIELD_MAX,
  CLIENT_DIAGNOSTIC_ENVELOPE_FIELD_MAX_LENGTH,
  CLIENT_DIAGNOSTIC_MAX_ACTION_IDS,
  CLIENT_DIAGNOSTIC_MAX_REQUEST_BODY_BYTES,
  CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH,
  type ClientDiagnosticFieldName,
  type ClientDiagnosticListHydrationPhase,
  type ClientDiagnosticSource,
  type ClientDiagnosticType,
} from './clientDiagnosticsContract';
import type { ClientDiagnosticEvent } from './clientDiagnosticsRecorder';

export type ClientDiagnosticFields = {
  actionId?: string;
  apiPath?: string;
  requestBody?: Record<string, unknown>;
  projectItemId?: string;
  issueNumber?: number;
  pendingCount?: number;
  failedCount?: number;
  legacyCount?: number;
  presentInQueue?: boolean;
  source?: ClientDiagnosticSource;
  reason?: string;
  failedStage?: 'attachment_upload' | 'operation_send';
  attachmentByteSize?: number;
  attachmentReceivedBytes?: number;
  attachmentsSentCount?: number;
  attachmentsTotalCount?: number;
  to?: 'offline' | 'online';
  errorName?: string;
  errorMessage?: string;
  actionIds?: string[];
  origin?: string;
  storageCreated?: boolean;
  storagePersisted?: boolean | null;
  mediaKind?: 'image' | 'video';
  cacheHit?: boolean;
  elapsedMs?: number;
  phase?: ClientDiagnosticListHydrationPhase;
  storedRevisionPresent?: boolean;
  activeTab?: string;
  surface?: ConsoleDisplaySurface;
  outcome?: ConsoleDisplayTimingOutcome;
  hiddenMs?: number;
  online?: boolean;
};

type ClientDiagnosticFieldOutsideContract = Exclude<
  keyof ClientDiagnosticFields,
  ClientDiagnosticFieldName
>;
export const clientDiagnosticFieldsWithinContract: [
  ClientDiagnosticFieldOutsideContract,
] extends [never]
  ? true
  : never = true;

export type ClientDiagnosticDraft = ClientDiagnosticFields & {
  type: ClientDiagnosticType;
};

export type ClientDiagnosticContext = {
  pageLoadId: string;
  bundleVersion: string;
  now: () => Date;
  createId: () => string;
};

const limitField = (key: string, value: unknown): unknown => {
  if (key === 'actionIds' && Array.isArray(value)) {
    return value
      .map((item) =>
        String(item).slice(0, CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH.actionId),
      )
      .filter((item) => item.length > 0)
      .slice(0, CLIENT_DIAGNOSTIC_MAX_ACTION_IDS);
  }
  if (
    key in CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH &&
    typeof value === 'string'
  ) {
    const limited = value.slice(
      0,
      CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH[
        key as keyof typeof CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH
      ],
    );
    return limited.length > 0 ? limited : undefined;
  }
  if (key in CLIENT_DIAGNOSTIC_COUNT_FIELD_MAX) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
    const maxValue =
      CLIENT_DIAGNOSTIC_COUNT_FIELD_MAX[
        key as keyof typeof CLIENT_DIAGNOSTIC_COUNT_FIELD_MAX
      ];
    return Math.min(maxValue, Math.max(0, Math.trunc(value)));
  }
  return value;
};

export const createClientDiagnosticEvent = (
  draft: ClientDiagnosticDraft,
  context: ClientDiagnosticContext,
): ClientDiagnosticEvent => {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(draft)) {
    if (value === undefined) continue;
    if (key === 'requestBody') {
      const requestBodyBytes = new TextEncoder().encode(
        JSON.stringify(value),
      ).length;
      if (requestBodyBytes > CLIENT_DIAGNOSTIC_MAX_REQUEST_BODY_BYTES) {
        fields.reason = 'request_body_too_large';
        continue;
      }
      fields[key] = value;
      continue;
    }
    const limited = limitField(key, value);
    if (limited !== undefined) fields[key] = limited;
  }
  return {
    ...fields,
    id: context.createId(),
    type: draft.type,
    at: context.now().toISOString(),
    pageLoadId: context.pageLoadId,
    bundleVersion: context.bundleVersion.slice(
      0,
      CLIENT_DIAGNOSTIC_ENVELOPE_FIELD_MAX_LENGTH.bundleVersion,
    ),
  };
};
