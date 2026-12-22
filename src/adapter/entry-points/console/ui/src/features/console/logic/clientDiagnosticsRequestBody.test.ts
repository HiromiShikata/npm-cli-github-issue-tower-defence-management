import {
  recordClientDiagnostic,
  type ClientDiagnosticDraft,
} from '../lib/clientDiagnostics';
import { CLIENT_DIAGNOSTICS_STORAGE_KEY } from './clientDiagnosticsRecorder';
import { CLIENT_DIAGNOSTIC_MAX_REQUEST_BODY_BYTES } from './clientDiagnosticsContract';

type DiagnosticEvent = Record<string, unknown>;

const storedEvents = (): DiagnosticEvent[] => {
  const raw = localStorage.getItem(CLIENT_DIAGNOSTICS_STORAGE_KEY);
  return raw === null ? [] : (JSON.parse(raw) as DiagnosticEvent[]);
};

beforeEach(() => {
  localStorage.clear();
});

describe('diagnostic requestBody budget', () => {
  test.each([
    {
      name: 'at the limit',
      body: { content: 'x'.repeat(CLIENT_DIAGNOSTIC_MAX_REQUEST_BODY_BYTES - 14) },
      keepsBody: true,
    },
    {
      name: 'one byte above the limit',
      body: { content: 'x'.repeat(CLIENT_DIAGNOSTIC_MAX_REQUEST_BODY_BYTES - 13) },
      keepsBody: false,
    },
  ])('records requestBody $name', ({ body, keepsBody }) => {
    recordClientDiagnostic({
      type: 'submit_persisted',
      actionId: 'budget-1',
      apiPath: '/api/comment',
      requestBody: body,
    } as ClientDiagnosticDraft & { requestBody: Record<string, unknown> });

    const event = storedEvents().at(-1);
    expect(event).toMatchObject({
      type: 'submit_persisted',
      actionId: 'budget-1',
      apiPath: '/api/comment',
      at: expect.any(String),
      ...(keepsBody ? { requestBody: body } : { reason: 'request_body_too_large' }),
    });
    if (!keepsBody) expect(event).not.toHaveProperty('requestBody');
  });
});
