import {
  type ConsoleE2eHarness,
  type ConsoleE2eSyncWriteGate,
  startConsoleE2eHarness,
} from './consoleTestHarness';
import type {
  CONSOLE_E2E_REORDER_HARNESS_MEMBERS,
  ConsoleE2eReorderHarnessChildRequest,
  ConsoleE2eReorderHarnessChildResponse,
} from './consoleTestHarnessProcessProtocol';

type ExposedMemberInvoker = (
  harness: ConsoleE2eHarness,
  args: unknown[],
) => unknown;

const exposedMembers: Record<
  (typeof CONSOLE_E2E_REORDER_HARNESS_MEMBERS)[number],
  ExposedMemberInvoker
> = {
  reorderStoryWritesStarted: (harness) => harness.reorderStoryWritesStarted,
  reorderStoryWritesCompleted: (harness) => harness.reorderStoryWritesCompleted,
  reorderStoryCalls: (harness) => harness.reorderStoryCalls,
  waitForReorderStoryWriteStart: (harness) =>
    harness.waitForReorderStoryWriteStart(),
  waitForReorderStoryWritesCompleted: (harness, args) =>
    harness.waitForReorderStoryWritesCompleted(args[0] as number | undefined),
  waitForReorderStoryOrder: (harness, args) =>
    harness.waitForReorderStoryOrder(args[0] as string[]),
  releaseHeldReorderStoryWrites: (harness) =>
    harness.releaseHeldReorderStoryWrites(),
  blockSyncWrites: (harness, args) =>
    harness.blockSyncWrites(args[0] as ConsoleE2eSyncWriteGate),
};

const isExposedMember = (
  member: string,
): member is keyof typeof exposedMembers =>
  Object.hasOwn(exposedMembers, member);

let harness: ConsoleE2eHarness | null = null;
let parentDisconnected = false;

const send = (
  response: ConsoleE2eReorderHarnessChildResponse,
  onSent: () => void = () => undefined,
): void => {
  process.send?.(response, () => onSent());
};

const stopHarnessAndExit = async (): Promise<void> => {
  await harness?.stop();
  process.exit(0);
};

const handleStart = async (
  request: Extract<ConsoleE2eReorderHarnessChildRequest, { type: 'start' }>,
): Promise<void> => {
  try {
    harness = await startConsoleE2eHarness(request.options);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
      () => process.exit(1),
    );
    return;
  }
  if (parentDisconnected) {
    await stopHarnessAndExit();
    return;
  }
  send({
    type: 'ready',
    endpoints: {
      baseUrl: harness.baseUrl,
      appUrl: harness.appUrl,
      appRootUrl: harness.appRootUrl,
      consoleDataOutputDir: harness.consoleDataOutputDir,
    },
  });
};

const handleCall = async (
  request: Extract<ConsoleE2eReorderHarnessChildRequest, { type: 'call' }>,
): Promise<void> => {
  if (harness === null || !isExposedMember(request.member)) {
    throw new Error(
      `console E2E harness member is not exposed: ${request.member}`,
    );
  }
  const value = await exposedMembers[request.member](harness, request.args);
  send({ type: 'result', id: request.id, value });
};

const handleStop = async (id: number): Promise<void> => {
  await harness?.stop();
  send({ type: 'result', id, value: null }, () => process.exit(0));
};

process.on('message', (request: ConsoleE2eReorderHarnessChildRequest) => {
  const failed = (error: unknown): void => {
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
      () => process.exit(1),
    );
  };
  if (request.type === 'start') {
    handleStart(request).catch(failed);
    return;
  }
  if (request.type === 'stop') {
    handleStop(request.id).catch(failed);
    return;
  }
  handleCall(request).catch((error: unknown) => {
    send({
      type: 'error',
      id: request.id,
      message: error instanceof Error ? error.message : String(error),
    });
  });
});

process.once('disconnect', () => {
  parentDisconnected = true;
  stopHarnessAndExit().catch(() => process.exit(1));
});
