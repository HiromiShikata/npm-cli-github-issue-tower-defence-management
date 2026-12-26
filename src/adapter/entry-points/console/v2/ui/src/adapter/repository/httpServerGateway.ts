import type {
  ServerGateway,
  ServerOperationSubmitInput,
} from '../../usecase/adapter-interface/serverGateway';

export const createHttpServerGateway = (
  fetchRequest: typeof fetch,
): ServerGateway => ({
  readChangesAfter: async () => {
    throw new Error('readChangesAfter is not implemented');
  },
  readFullSnapshot: async () => {
    throw new Error('readFullSnapshot is not implemented');
  },
  submitOperation: async (
    pjcode: string,
    operation: ServerOperationSubmitInput,
  ) => {
    let response: Response;
    try {
      response = await fetchRequest(
        `/v2/api/projects/${encodeURIComponent(pjcode)}/operations`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'idempotency-key': operation.operationId,
          },
          credentials: 'same-origin',
          body: JSON.stringify({
            operationId: operation.operationId,
            projectItemId: operation.projectItemId,
            kind: operation.value.kind,
            value: operation.value,
          }),
        },
      );
    } catch {
      return { kind: 'notReached' };
    }
    if ([502, 503, 504].includes(response.status))
      return { kind: 'notReached' };
    if (response.status !== 200)
      throw new Error(
        `Unexpected operation response status ${response.status}`,
      );
    const body = (await response.json()) as { kind?: string; reason?: string };
    if (body.kind === 'applied') return { kind: 'applied' };
    if (body.kind === 'rejected')
      return { kind: 'rejected', reason: body.reason ?? 'rejected' };
    throw new Error('Unexpected operation response');
  },
});
