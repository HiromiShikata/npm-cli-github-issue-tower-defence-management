import {
  createSubmitRemovalAuditRecord,
  flushSubmitRemovalAudits,
} from './clientDiagnostics';
import { durableSubmitQueueStore } from './durableSubmitQueueStore';

type Outcome = { status: number } | 'network_error';

let outcome: Outcome = { status: 200 };
let sentBodies: string[] = [];

class ScriptedXMLHttpRequest {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  timeout = 0;
  status = 0;
  responseText = '';
  open(): void {}
  setRequestHeader(): void {}
  send(body: string): void {
    sentBodies.push(body);
    queueMicrotask(() => {
      if (outcome === 'network_error') {
        this.onerror?.();
        return;
      }
      this.status = outcome.status;
      this.responseText = '{}';
      this.onload?.();
    });
  }
}

beforeEach(() => {
  sentBodies = [];
  outcome = { status: 200 };
  globalThis.XMLHttpRequest =
    ScriptedXMLHttpRequest as unknown as typeof XMLHttpRequest;
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

const queueRemovalAudit = async (actionId: string): Promise<void> => {
  await durableSubmitQueueStore.removeAction(
    actionId,
    createSubmitRemovalAuditRecord(actionId, 'delivered'),
  );
};

describe('flushSubmitRemovalAudits', () => {
  it('sends each audit record and deletes it once the server accepts it', async () => {
    await queueRemovalAudit('accepted-action');

    await flushSubmitRemovalAudits();

    expect(await durableSubmitQueueStore.listSubmitRemovalAudits()).toEqual([]);
    expect(sentBodies).toHaveLength(1);
    const sent = JSON.parse(sentBodies[0]) as {
      events: Array<Record<string, unknown>>;
    };
    expect(sent.events).toEqual([
      expect.objectContaining({
        type: 'submit_removal_audit',
        actionId: 'accepted-action',
        reason: 'delivered',
      }),
    ]);
  });

  it.each([
    ['an HTTP 503 response', { status: 503 } as Outcome],
    ['an HTTP 400 response', { status: 400 } as Outcome],
    ['an HTTP 413 response', { status: 413 } as Outcome],
    ['a network error', 'network_error' as Outcome],
  ])(
    'keeps the audit record on the device when the send fails with %s',
    async (_name, failure) => {
      outcome = failure;
      await queueRemovalAudit('unacknowledged-action');

      await flushSubmitRemovalAudits();

      const kept = await durableSubmitQueueStore.listSubmitRemovalAudits();
      expect(kept.map((audit) => audit.actionId)).toEqual([
        'unacknowledged-action',
      ]);
    },
  );

  it('sends the kept audit record again on a later flush and then deletes it', async () => {
    outcome = { status: 503 };
    await queueRemovalAudit('retried-action');
    await flushSubmitRemovalAudits();

    outcome = { status: 200 };
    await flushSubmitRemovalAudits();

    expect(await durableSubmitQueueStore.listSubmitRemovalAudits()).toEqual([]);
  });
});
