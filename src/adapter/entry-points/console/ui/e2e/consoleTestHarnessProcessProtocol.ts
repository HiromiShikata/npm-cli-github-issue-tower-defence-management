import type { startConsoleE2eHarness } from './consoleTestHarness';

export type ConsoleE2eReorderHarnessOptions = Pick<
  NonNullable<Parameters<typeof startConsoleE2eHarness>[0]>,
  'productionScaleTaskDetail' | 'holdReorderStoryWrites'
>;

export type ConsoleE2eReorderHarnessEndpoints = {
  baseUrl: string;
  appUrl: string;
  appRootUrl: string;
  consoleDataOutputDir: string;
};

export type ConsoleE2eReorderHarnessChildRequest =
  | { type: 'start'; options: ConsoleE2eReorderHarnessOptions }
  | { type: 'call'; id: number; member: string; args: unknown[] }
  | { type: 'stop'; id: number };

export type ConsoleE2eReorderHarnessChildResponse =
  | { type: 'ready'; endpoints: ConsoleE2eReorderHarnessEndpoints }
  | { type: 'result'; id: number; value: unknown }
  | { type: 'error'; id: number; message: string };

export const CONSOLE_E2E_REORDER_HARNESS_MEMBERS = [
  'reorderStoryWritesStarted',
  'reorderStoryWritesCompleted',
  'reorderStoryCalls',
  'waitForReorderStoryWriteStart',
  'waitForReorderStoryWritesCompleted',
  'waitForReorderStoryOrder',
  'releaseHeldReorderStoryWrites',
  'blockSyncWrites',
] as const;
