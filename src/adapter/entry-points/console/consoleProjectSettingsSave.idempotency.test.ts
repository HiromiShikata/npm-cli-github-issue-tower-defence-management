import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import {
  type ConsoleOperationContext,
  runConsoleOperationOnce,
} from './consoleOperationApi';

test('processes a retried project settings save with the same action id once', async () => {
  const consoleDataOutputDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'console-project-settings-save-'),
  );
  try {
    const context = mock<ConsoleOperationContext>();
    context.consoleDataOutputDir = consoleDataOutputDir;
    let operationCount = 0;
    const operation = async () => {
      operationCount += 1;
      return { statusCode: 200, body: { ok: true, value: 5 } };
    };
    await runConsoleOperationOnce(
      context,
      'project-settings-acme-5',
      operation,
    );
    const retry = await runConsoleOperationOnce(
      context,
      'project-settings-acme-5',
      operation,
    );
    expect(retry?.body).toEqual({ ok: true, value: 5, duplicate: true });
    expect(operationCount).toBe(1);
  } finally {
    fs.rmSync(consoleDataOutputDir, { recursive: true, force: true });
  }
});
