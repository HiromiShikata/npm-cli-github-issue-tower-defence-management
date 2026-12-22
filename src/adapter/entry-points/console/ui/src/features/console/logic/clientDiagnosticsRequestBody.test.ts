import {
  recordClientDiagnostic,
  type ClientDiagnosticDraft,
} from '../lib/clientDiagnostics';
import { CLIENT_DIAGNOSTICS_STORAGE_KEY } from './clientDiagnosticsRecorder';
import {
  CLIENT_DIAGNOSTICS_STORAGE_BYTE_LIMIT,
  createClientDiagnosticsRecorder,
  type ClientDiagnosticEvent,
  type ClientDiagnosticsKeyValueStorage,
} from './clientDiagnosticsRecorder';
import { CLIENT_DIAGNOSTIC_MAX_REQUEST_BODY_BYTES } from './clientDiagnosticsContract';

type DiagnosticEvent = Record<string, unknown>;

const storedEvents = (): DiagnosticEvent[] => {
  const raw = localStorage.getItem(CLIENT_DIAGNOSTICS_STORAGE_KEY);
  return raw === null ? [] : (JSON.parse(raw) as DiagnosticEvent[]);
};

beforeEach(() => {
  localStorage.clear();
});

const event = (id: string, filler = ''): ClientDiagnosticEvent => ({
  id,
  type: 'submit_persisted',
  at: '2026-11-30T02:00:00.000Z',
  pageLoadId: 'page-1',
  bundleVersion: 'v1',
  filler,
});

const eventWithArraySize = (
  id: string,
  targetBytes: number,
): ClientDiagnosticEvent => {
  const empty = JSON.stringify([event(id)]).length;
  return event(id, 'x'.repeat(targetBytes - empty));
};

describe('diagnostic requestBody budget', () => {
  test.each([
    {
      name: 'at the limit',
      body: {
        content: 'x'.repeat(CLIENT_DIAGNOSTIC_MAX_REQUEST_BODY_BYTES - 14),
      },
      keepsBody: true,
    },
    {
      name: 'one byte above the limit',
      body: {
        content: 'x'.repeat(CLIENT_DIAGNOSTIC_MAX_REQUEST_BODY_BYTES - 13),
      },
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
      ...(keepsBody
        ? { requestBody: body }
        : { reason: 'request_body_too_large' }),
    });
    if (!keepsBody) expect(event).not.toHaveProperty('requestBody');
  });

  test.each([
    {
      name: 'under the storage limit',
      events: () => [
        eventWithArraySize('under', CLIENT_DIAGNOSTICS_STORAGE_BYTE_LIMIT - 1),
      ],
      expectedIds: ['under'],
    },
    {
      name: 'exactly at the storage limit',
      events: () => [
        eventWithArraySize('exact', CLIENT_DIAGNOSTICS_STORAGE_BYTE_LIMIT),
      ],
      expectedIds: ['exact'],
    },
    {
      name: 'over the storage limit',
      events: () => [
        eventWithArraySize('oldest', CLIENT_DIAGNOSTICS_STORAGE_BYTE_LIMIT / 2),
        eventWithArraySize(
          'newest',
          CLIENT_DIAGNOSTICS_STORAGE_BYTE_LIMIT / 2 + 100,
        ),
      ],
      expectedIds: ['newest'],
    },
    {
      name: 'one oversized event alone',
      events: () => [
        eventWithArraySize(
          'oversized',
          CLIENT_DIAGNOSTICS_STORAGE_BYTE_LIMIT + 1,
        ),
      ],
      expectedIds: [],
    },
  ])(
    'keeps the newest events when the serialized buffer is $name',
    ({ events, expectedIds }) => {
      const values = new Map<string, string>();
      const storage: ClientDiagnosticsKeyValueStorage = {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
      };
      const recorder = createClientDiagnosticsRecorder({
        storage,
        send: () => new Promise<void>(() => undefined),
        createId: () => 'generated-id',
        onStorageError: () => undefined,
        onSendError: () => undefined,
      });

      for (const diagnosticEvent of events()) recorder.record(diagnosticEvent);

      const stored = JSON.parse(
        values.get(CLIENT_DIAGNOSTICS_STORAGE_KEY) ?? '[]',
      ) as ClientDiagnosticEvent[];
      expect(stored.map(({ id }) => id)).toEqual(expectedIds);
      expect(stored.at(-1)?.id).toBe(expectedIds.at(-1));
    },
  );

  test('reports a save error when storage rejects persistence', () => {
    const cause = new Error('storage full');
    const storage: ClientDiagnosticsKeyValueStorage = {
      getItem: () => null,
      setItem: () => {
        throw cause;
      },
    };
    const storageErrors: Array<['load' | 'save', unknown]> = [];
    const recorder = createClientDiagnosticsRecorder({
      storage,
      send: () => new Promise<void>(() => undefined),
      createId: () => 'generated-id',
      onStorageError: (operation, error) =>
        storageErrors.push([operation, error]),
      onSendError: () => undefined,
    });

    recorder.record(event('save-error'));

    expect(storageErrors).toEqual([['save', cause]]);
  });
});
