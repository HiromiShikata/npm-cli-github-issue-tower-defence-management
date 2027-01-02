export const CLIENT_DIAGNOSTIC_EVENT_TYPES = [
  'submit_persisted',
  'persist_threw',
  'submit_held_offline',
  'submit_removed',
  'submit_removal_audit',
  'submit_marked_failed',
  'submit_auto_retried',
  'submit_resend_failed',
  'mount_snapshot',
  'queue_load_failed',
  'connectivity_changed',
  'media_shown',
  'media_load_failed',
  'list_hydration_progress',
  'page_display_timing',
] as const;
export type ClientDiagnosticType =
  (typeof CLIENT_DIAGNOSTIC_EVENT_TYPES)[number];

export const CLIENT_DIAGNOSTIC_LIST_HYDRATION_PHASES = [
  'open_started',
  'open_succeeded',
  'get_succeeded',
  'miss',
  'transaction_completed',
  'error',
  'published',
  'network_published',
] as const;
export type ClientDiagnosticListHydrationPhase =
  (typeof CLIENT_DIAGNOSTIC_LIST_HYDRATION_PHASES)[number];

export const CLIENT_DIAGNOSTIC_SOURCES = [
  'direct_comment',
  'queued_action',
  'failed_submit',
  'legacy_migration',
  'unspecified',
] as const;
export type ClientDiagnosticSource = (typeof CLIENT_DIAGNOSTIC_SOURCES)[number];

export const CLIENT_DIAGNOSTIC_MEDIA_LOAD_FAILURE_CAUSES = [
  'not_found',
  'unsupported_format',
  'forbidden',
  'authentication',
  'client_error',
  'upstream_error',
  'timeout',
  'network_unreachable',
] as const;
export type ClientDiagnosticMediaLoadFailureCause =
  (typeof CLIENT_DIAGNOSTIC_MEDIA_LOAD_FAILURE_CAUSES)[number];

export const CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH = {
  actionId: 120,
  apiPath: 200,
  projectItemId: 120,
  reason: 200,
  errorName: 100,
  errorMessage: 300,
  activeTab: 32,
  surface: 32,
  outcome: 32,
} as const;
export const CLIENT_DIAGNOSTIC_MAX_ACTION_IDS = 20;

export const CLIENT_DIAGNOSTICS_REQUEST_PATH = '/api/clientdiagnostics';
export const CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST = 50;
export const CLIENT_DIAGNOSTIC_BATCH_BYTE_BUDGET = 48 * 1024;
export const CLIENT_DIAGNOSTIC_MAX_REQUEST_BODY_BYTES = 768 * 1024;
export const CLIENT_DIAGNOSTIC_MAX_BODY_BYTES = 1024 * 1024;
export const CLIENT_DIAGNOSTIC_ENVELOPE_FIELD_MAX_LENGTH = {
  at: 40,
  pageLoadId: 64,
  bundleVersion: 64,
} as const;
export const CLIENT_DIAGNOSTIC_COUNT_FIELD_MAX = {
  issueNumber: 10_000_000,
  pendingCount: 100_000,
  failedCount: 100_000,
  legacyCount: 100_000,
  elapsedMs: 600_000,
  hiddenMs: 600_000,
  httpStatus: 999,
  attempts: 100_000,
} as const;
export const CLIENT_DIAGNOSTIC_FIELD_NAMES = [
  'at',
  'pageLoadId',
  'bundleVersion',
  'actionId',
  'apiPath',
  'requestBody',
  'projectItemId',
  'issueNumber',
  'pendingCount',
  'failedCount',
  'legacyCount',
  'presentInQueue',
  'source',
  'reason',
  'to',
  'errorName',
  'errorMessage',
  'actionIds',
  'origin',
  'storageCreated',
  'storagePersisted',
  'mediaKind',
  'cacheHit',
  'elapsedMs',
  'phase',
  'storedRevisionPresent',
  'activeTab',
  'surface',
  'outcome',
  'hiddenMs',
  'online',
  'cause',
  'httpStatus',
  'attempts',
  'failureDurationMs',
] as const;
export type ClientDiagnosticFieldName =
  (typeof CLIENT_DIAGNOSTIC_FIELD_NAMES)[number];
