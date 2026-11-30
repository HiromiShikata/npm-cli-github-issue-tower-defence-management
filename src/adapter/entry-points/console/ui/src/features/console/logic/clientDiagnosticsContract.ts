export const CLIENT_DIAGNOSTIC_EVENT_TYPES = [
  'submit_persisted',
  'persist_threw',
  'submit_held_offline',
  'submit_removed',
  'submit_marked_failed',
  'mount_snapshot',
  'queue_load_failed',
] as const;
export type ClientDiagnosticType =
  (typeof CLIENT_DIAGNOSTIC_EVENT_TYPES)[number];

export const CLIENT_DIAGNOSTIC_SOURCES = [
  'direct_comment',
  'queued_action',
  'failed_submit',
  'legacy_migration',
  'unspecified',
] as const;
export type ClientDiagnosticSource = (typeof CLIENT_DIAGNOSTIC_SOURCES)[number];

export const CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH = {
  actionId: 120,
  apiPath: 200,
  projectItemId: 120,
  reason: 200,
  errorName: 100,
  errorMessage: 300,
} as const;
export const CLIENT_DIAGNOSTIC_MAX_ACTION_IDS = 20;
