import { mock } from 'jest-mock-extended';
import {
  type ConsoleOperationContext,
  runConsoleOperationOnce,
} from './consoleOperationApi';

describe('console operation action id concurrency', () => {
  it('executes one operation when two requests with the same action id arrive together', async () => {
    const context = mock<ConsoleOperationContext>();
    context.consoleDataOutputDir = null;
    context.consoleActionStoreDir = null;
    context.issueAttachmentRepository = null;
    context.resolveProjectRepository = null;
    context.invalidateProject = null;
    context.updateProjectCacheEntry = null;
    context.patchItemIntoQueuedTab = null;
    context.resolveWorkflowProjectBinding = null;
    context.workflowRepositoryNameWithOwner = null;
    let releaseOperation!: () => void;
    const operationStarted = new Promise<void>((resolve) => {
      releaseOperation = resolve;
    });
    let executionCount = 0;
    const operation = async () => {
      executionCount += 1;
      await operationStarted;
      return { statusCode: 200, body: { ok: true } };
    };

    const firstRequest = runConsoleOperationOnce(
      context,
      'same-action-id',
      operation,
    );
    const secondRequest = runConsoleOperationOnce(
      context,
      'same-action-id',
      operation,
    );
    await Promise.resolve();
    releaseOperation();

    const [firstResponse, secondResponse] = await Promise.all([
      firstRequest,
      secondRequest,
    ]);

    expect(firstResponse).toEqual({
      statusCode: 200,
      body: { ok: true },
    });
    expect(secondResponse).toEqual({
      statusCode: 200,
      body: { ok: true, duplicate: true },
    });
    expect(executionCount).toBe(1);
  });
});
