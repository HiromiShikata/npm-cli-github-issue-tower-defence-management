import { type ChildProcess, fork } from 'node:child_process';
import * as path from 'node:path';
import type {
  ConsoleE2eReorderStoryCall,
  ConsoleE2eSyncWriteGate,
} from './consoleTestHarness';
import type {
  ConsoleE2eReorderHarnessChildRequest,
  ConsoleE2eReorderHarnessChildResponse,
  ConsoleE2eReorderHarnessEndpoints,
  ConsoleE2eReorderHarnessOptions,
} from './consoleTestHarnessProcessProtocol';

export type ConsoleE2eReorderHarness = ConsoleE2eReorderHarnessEndpoints & {
  processId: number;
  reorderStoryWritesStarted: () => Promise<number>;
  reorderStoryWritesCompleted: () => Promise<number>;
  reorderStoryCalls: () => Promise<ConsoleE2eReorderStoryCall[]>;
  waitForReorderStoryWriteStart: () => Promise<void>;
  waitForReorderStoryWritesCompleted: (
    minimumCompleted?: number,
  ) => Promise<void>;
  waitForReorderStoryOrder: (expectedStoryOptionIds: string[]) => Promise<void>;
  releaseHeldReorderStoryWrites: () => Promise<void>;
  blockSyncWrites: (gate: ConsoleE2eSyncWriteGate) => Promise<void>;
  stop: () => Promise<void>;
};

export type { ConsoleE2eReorderHarnessOptions };

const TYPESCRIPT_LOADER_PATH = path.join(
  __dirname,
  'consoleTestHarnessTypeScriptLoader.js',
);
const HARNESS_PROCESS_ENTRY_PATH = path.join(
  __dirname,
  'consoleTestHarnessProcessEntry.ts',
);
const STDERR_TAIL_LENGTH = 8000;

const liveChildren = new Set<ChildProcess>();
process.once('exit', () => {
  for (const child of liveChildren) child.kill('SIGKILL');
});

type PendingCall = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

export const startConsoleE2eReorderHarness = (
  options: ConsoleE2eReorderHarnessOptions,
  startOptions: { entryPath?: string } = {},
): Promise<ConsoleE2eReorderHarness> =>
  new Promise((resolve, reject) => {
    const child = fork(
      startOptions.entryPath ?? HARNESS_PROCESS_ENTRY_PATH,
      [],
      {
        execArgv: ['--require', TYPESCRIPT_LOADER_PATH],
        silent: true,
      },
    );
    liveChildren.add(child);
    const exited = new Promise<void>((resolveExit) => {
      child.once('exit', () => resolveExit());
    });
    const pending = new Map<number, PendingCall>();
    let nextRequestId = 1;
    let stderrTail = '';
    let ready = false;
    let stopRequested = false;
    let exitedWith: string | null = null;

    child.stdout?.on('data', (chunk: Buffer) => process.stdout.write(chunk));
    child.stderr?.on('data', (chunk: Buffer) => {
      process.stderr.write(chunk);
      stderrTail = `${stderrTail}${chunk.toString()}`.slice(
        -STDERR_TAIL_LENGTH,
      );
    });

    const send = (request: ConsoleE2eReorderHarnessChildRequest): void => {
      child.send(request);
    };

    const call = (member: string, args: unknown[]): Promise<unknown> =>
      new Promise((resolveCall, rejectCall) => {
        const id = nextRequestId;
        nextRequestId += 1;
        pending.set(id, { resolve: resolveCall, reject: rejectCall });
        send({ type: 'call', id, member, args });
      });

    const exitedError = (): Error =>
      new Error(
        `console E2E harness child process ${exitedWith ?? 'exited'}:\n${stderrTail}`,
      );

    child.on('message', (response: ConsoleE2eReorderHarnessChildResponse) => {
      if (response.type === 'ready') {
        ready = true;
        resolve({
          ...response.endpoints,
          processId: child.pid ?? -1,
          reorderStoryWritesStarted: async () =>
            (await call('reorderStoryWritesStarted', [])) as number,
          reorderStoryWritesCompleted: async () =>
            (await call('reorderStoryWritesCompleted', [])) as number,
          reorderStoryCalls: async () =>
            (await call(
              'reorderStoryCalls',
              [],
            )) as ConsoleE2eReorderStoryCall[],
          waitForReorderStoryWriteStart: async () => {
            await call('waitForReorderStoryWriteStart', []);
          },
          waitForReorderStoryWritesCompleted: async (minimumCompleted) => {
            await call('waitForReorderStoryWritesCompleted', [
              minimumCompleted,
            ]);
          },
          waitForReorderStoryOrder: async (expectedStoryOptionIds) => {
            await call('waitForReorderStoryOrder', [expectedStoryOptionIds]);
          },
          releaseHeldReorderStoryWrites: async () => {
            await call('releaseHeldReorderStoryWrites', []);
          },
          blockSyncWrites: async (gate) => {
            await call('blockSyncWrites', [gate]);
          },
          stop: async () => {
            if (stopRequested) return;
            stopRequested = true;
            const stopId = nextRequestId;
            nextRequestId += 1;
            await new Promise<void>((resolveStop) => {
              pending.set(stopId, {
                resolve: () => resolveStop(),
                reject: () => resolveStop(),
              });
              send({ type: 'stop', id: stopId });
            });
            await exited;
          },
        });
        return;
      }
      const pendingCall = pending.get(response.id);
      pending.delete(response.id);
      if (pendingCall === undefined) return;
      if (response.type === 'error') {
        pendingCall.reject(new Error(response.message));
        return;
      }
      pendingCall.resolve(response.value);
    });

    child.on('error', (error) => {
      if (!ready) reject(error);
    });

    child.once('exit', (code, signal) => {
      liveChildren.delete(child);
      exitedWith = `exited with code ${code} and signal ${signal}`;
      if (!ready) {
        reject(exitedError());
        return;
      }
      for (const pendingCall of pending.values()) {
        if (stopRequested) pendingCall.resolve(undefined);
        else pendingCall.reject(exitedError());
      }
      pending.clear();
    });

    send({ type: 'start', options });
  });
