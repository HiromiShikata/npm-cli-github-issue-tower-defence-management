import {
  CLIENT_DIAGNOSTICS_REQUEST_PATH,
  createClientDiagnosticEvent,
  sendClientDiagnostics,
} from './clientDiagnostics';

describe('createClientDiagnosticEvent', () => {
  test('adds identity, time, page load and bundle context and drops undefined fields', () => {
    const event = createClientDiagnosticEvent(
      {
        type: 'submit_removed',
        actionId: 'a1',
        reason: 'delivered',
        pendingCount: 0,
        errorName: undefined,
      },
      {
        pageLoadId: 'page-1',
        bundleVersion: 'v9',
        now: () => new Date('2026-11-30T02:00:00.000Z'),
        createId: () => 'event-1',
      },
    );
    expect(event).toEqual({
      id: 'event-1',
      type: 'submit_removed',
      actionId: 'a1',
      reason: 'delivered',
      pendingCount: 0,
      at: '2026-11-30T02:00:00.000Z',
      pageLoadId: 'page-1',
      bundleVersion: 'v9',
    });
    expect('errorName' in event).toBe(false);
  });
});

describe('createClientDiagnosticEvent limits', () => {
  test('truncates text and lists to the server limits so an accepted event stays accepted', () => {
    const event = createClientDiagnosticEvent(
      {
        type: 'mount_snapshot',
        errorMessage: 'm'.repeat(500),
        actionId: 'a'.repeat(300),
        actionIds: Array.from({ length: 30 }, (_, index) => `id${index}`),
      },
      {
        pageLoadId: 'p',
        bundleVersion: 'v',
        now: () => new Date(0),
        createId: () => 'e',
      },
    );
    expect(event.errorMessage).toHaveLength(300);
    expect(event.actionId).toHaveLength(120);
    expect(event.actionIds).toHaveLength(20);
  });
});

type FakeRequestOutcome =
  { status: number; responseText?: string } | 'network-error' | 'timeout';

const installFakeXhr = (outcome: FakeRequestOutcome) => {
  const sent: {
    method?: string;
    url?: string;
    body?: string;
    headers: Record<string, string>;
  } = {
    headers: {},
  };
  class FakeXmlHttpRequest {
    status = 0;
    responseText = '';
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    timeout = 0;
    open(method: string, url: string) {
      sent.method = method;
      sent.url = url;
    }
    setRequestHeader(name: string, value: string) {
      sent.headers[name] = value;
    }
    send(body: string) {
      sent.body = body;
      queueMicrotask(() => {
        if (outcome === 'network-error') {
          this.onerror?.();
          return;
        }
        if (outcome === 'timeout') {
          this.ontimeout?.();
          return;
        }
        this.status = outcome.status;
        this.responseText = outcome.responseText ?? '';
        this.onload?.();
      });
    }
  }
  const original = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest =
    FakeXmlHttpRequest as unknown as typeof XMLHttpRequest;
  return {
    sent,
    restore: () => {
      globalThis.XMLHttpRequest = original;
    },
  };
};

describe('createClientDiagnosticEvent empty values', () => {
  test('drops empty text fields and empty list items so the server never rejects the batch', () => {
    const event = createClientDiagnosticEvent(
      {
        type: 'queue_load_failed',
        errorMessage: '',
        actionId: '',
        actionIds: ['', 'a1'],
      },
      {
        pageLoadId: 'p',
        bundleVersion: 'v',
        now: () => new Date(0),
        createId: () => 'e',
      },
    );
    expect(event).not.toHaveProperty('errorMessage');
    expect(event).not.toHaveProperty('actionId');
    expect(event.actionIds).toEqual(['a1']);
  });
});

describe('sendClientDiagnostics', () => {
  test('posts the events without their local ids to the diagnostics path as JSON', async () => {
    const fake = installFakeXhr({ status: 200 });
    try {
      await sendClientDiagnostics([
        {
          id: 'local-1',
          type: 'mount_snapshot',
          at: 't',
          pageLoadId: 'p',
          bundleVersion: 'v',
          pendingCount: 2,
        },
      ]);
    } finally {
      fake.restore();
    }
    expect(fake.sent.method).toBe('POST');
    expect(fake.sent.url).toBe(CLIENT_DIAGNOSTICS_REQUEST_PATH);
    expect(fake.sent.headers['Content-Type']).toBe('application/json');
    const body: unknown = JSON.parse(fake.sent.body ?? 'null');
    expect(body).toEqual({
      events: [
        {
          type: 'mount_snapshot',
          at: 't',
          pageLoadId: 'p',
          bundleVersion: 'v',
          pendingCount: 2,
        },
      ],
    });
  });

  test.each([[200], [204], [299]])('resolves on HTTP %i', async (status) => {
    const fake = installFakeXhr({ status });
    try {
      await expect(
        sendClientDiagnostics([
          {
            id: 'x',
            type: 'mount_snapshot',
            at: 't',
            pageLoadId: 'p',
            bundleVersion: 'v',
          },
        ]),
      ).resolves.toBeUndefined();
    } finally {
      fake.restore();
    }
  });

  test.each([[400], [503]])(
    'rejects when the server answers HTTP %i so the events are kept',
    async (status) => {
      const fake = installFakeXhr({ status });
      try {
        await expect(
          sendClientDiagnostics([
            {
              id: 'x',
              type: 'mount_snapshot',
              at: 't',
              pageLoadId: 'p',
              bundleVersion: 'v',
            },
          ]),
        ).rejects.toThrow(`HTTP ${status}`);
      } finally {
        fake.restore();
      }
    },
  );

  test('rejects with the HTTP status and server error text from a JSON response', async () => {
    const fake = installFakeXhr({
      status: 400,
      responseText: JSON.stringify({
        error: 'events[0].bundleVersion is too long',
      }),
    });
    try {
      const failure = await sendClientDiagnostics([
        {
          id: 'x',
          type: 'mount_snapshot',
          at: 't',
          pageLoadId: 'p',
          bundleVersion: 'v',
        },
      ]).catch((cause: unknown) => cause);
      expect(failure).toBeInstanceOf(Error);
      expect(failure).toMatchObject({ status: 400 });
      expect((failure as Error).message).toContain(
        'events[0].bundleVersion is too long',
      );
    } finally {
      fake.restore();
    }
  });

  test('rejects on a timeout so the events are kept', async () => {
    const fake = installFakeXhr('timeout');
    try {
      await expect(
        sendClientDiagnostics([
          {
            id: 'x',
            type: 'mount_snapshot',
            at: 't',
            pageLoadId: 'p',
            bundleVersion: 'v',
          },
        ]),
      ).rejects.toThrow('Client diagnostics request timed out');
    } finally {
      fake.restore();
    }
  });

  test('rejects on a network error so the events are kept', async () => {
    const fake = installFakeXhr('network-error');
    try {
      await expect(
        sendClientDiagnostics([
          {
            id: 'x',
            type: 'mount_snapshot',
            at: 't',
            pageLoadId: 'p',
            bundleVersion: 'v',
          },
        ]),
      ).rejects.toThrow('could not reach the console server');
    } finally {
      fake.restore();
    }
  });
});
