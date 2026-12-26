import { describe, expect, it, vi } from 'vitest';
import { createHttpServerGateway } from './httpServerGateway';

describe('createHttpServerGateway', () => {
  const operation = {
    operationId: 'idempotency-key-fixture',
    projectItemId: 'item-456',
    value: {
      kind: 'Status' as const,
      statusName: 'In Progress',
      commentBody: null,
    },
  };

  it('submits an operation to the project operations endpoint', async () => {
    const fetchRequest = vi.fn<typeof fetch>().mockResolvedValue({
      status: 200,
      json: vi.fn().mockResolvedValue({ kind: 'applied' }),
    } as unknown as Response);

    await createHttpServerGateway(fetchRequest).submitOperation(
      'project/code',
      operation,
    );

    expect(fetchRequest).toHaveBeenCalledOnce();
    expect(fetchRequest).toHaveBeenCalledWith(
      '/v2/api/projects/project%2Fcode/operations',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': 'idempotency-key-fixture',
        },
        credentials: 'same-origin',
        body: JSON.stringify({
          operationId: 'idempotency-key-fixture',
          projectItemId: 'item-456',
          kind: 'Status',
          value: operation.value,
        }),
      },
    );
  });

  it('maps operation responses', async () => {
    const cases = [
      {
        name: 'applied',
        response: { status: 200, body: { kind: 'applied' } },
        expected: { kind: 'applied' },
      },
      {
        name: 'rejected with a reason',
        response: { status: 200, body: { kind: 'rejected', reason: 'x' } },
        expected: { kind: 'rejected', reason: 'x' },
      },
      {
        name: 'rejected without a reason',
        response: { status: 200, body: { kind: 'rejected' } },
        expected: { kind: 'rejected', reason: 'rejected' },
      },
      ...[502, 503, 504].map((status) => ({
        name: `status ${status}`,
        response: { status, body: {} },
        expected: { kind: 'notReached' },
      })),
      {
        name: 'network error',
        error: new Error('network error'),
        expected: { kind: 'notReached' },
      },
      ...[500, 405].map((status) => ({
        name: `status ${status}`,
        response: { status, body: {} },
        expectedError: `Unexpected operation response status ${status}`,
      })),
      {
        name: 'unexpected response kind',
        response: { status: 200, body: { kind: 'somethingElse' } },
        expectedError: 'Unexpected operation response',
      },
    ];

    for (const testCase of cases) {
      const fetchRequest = vi.fn<typeof fetch>();
      if ('error' in testCase) {
        fetchRequest.mockRejectedValue(testCase.error);
      } else {
        fetchRequest.mockResolvedValue({
          status: testCase.response.status,
          json: vi.fn().mockResolvedValue(testCase.response.body),
        } as unknown as Response);
      }

      const submitOperation = createHttpServerGateway(
        fetchRequest,
      ).submitOperation('project/code', operation);

      if ('expectedError' in testCase) {
        await expect(submitOperation).rejects.toThrow(testCase.expectedError);
      } else {
        await expect(submitOperation).resolves.toEqual(testCase.expected);
      }
    }
  });

  it('rejects readChangesAfter as an unimplemented method', async () => {
    await expect(
      createHttpServerGateway(vi.fn<typeof fetch>()).readChangesAfter(
        'project/code',
        0,
      ),
    ).rejects.toThrow('readChangesAfter');
  });

  it('rejects readFullSnapshot as an unimplemented method', async () => {
    await expect(
      createHttpServerGateway(vi.fn<typeof fetch>()).readFullSnapshot(
        'project/code',
      ),
    ).rejects.toThrow('readFullSnapshot');
  });
});
