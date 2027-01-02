import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFileRateLimitWriteQueue } from '../../repositories/issue/rateLimitWriteQueue';
import { createConsolePressedOperationQueue } from './consolePressedOperationQueue';

const first = { actionId: 'earlier', acceptsInProgress: true };
const later = {
  actionId: 'later',
  acceptsInProgress: true,
  predecessorActionId: 'earlier',
  text: 'later body',
};

describe('pressed operation chained resend', () => {
  let directory: string;
  let now: Date;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'chained-resend-'));
    now = new Date('2026-01-01T00:00:00Z');
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it.each([
    ['during the dependent write', false],
    ['before the predecessor and after the dependent complete', true],
  ])(
    'dispatches the dependent once with resend %s',
    async (_name, extraTicks) => {
      let releaseFirst = () => {};
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let releaseLater = () => {};
      const laterGate = new Promise<void>((resolve) => {
        releaseLater = resolve;
      });
      let signalLater = () => {};
      const laterStarted = new Promise<void>((resolve) => {
        signalLater = resolve;
      });
      const dispatch = jest.fn(async (path: string, _body: unknown) => {
        if (path === '/api/comment')
          return {
            statusCode: 200,
            body: { ok: true },
            backgroundTask: firstGate,
          };
        signalLater();
        await laterGate;
        return { statusCode: 200, body: { ok: true } };
      });
      const queue = createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
        outcomes: createFileRateLimitWriteQueue(
          join(directory, 'outcomes.json'),
        ),
        now: () => now,
        log: () => {},
        dispatch,
      });
      const accepted = await queue.run('/api/comment', first);
      const dependent = await queue.run('/api/triage', later);
      if (extraTicks) await queue.resend();
      releaseFirst();
      await accepted.backgroundTask;
      await laterStarted;
      const resend = queue.resend();
      releaseLater();
      await resend;
      await dependent.backgroundTask;
      if (extraTicks) await queue.resend();
      const dependentCalls = dispatch.mock.calls.filter(
        ([path]) => path === '/api/triage',
      );
      expect(dependentCalls).toHaveLength(1);
      expect(dependentCalls[0]).toEqual(['/api/triage', later]);
    },
  );
});
