import { afterEach, describe, expect, it, vi } from 'vitest';
import { consoleV2SnapshotBodyOf } from '../../../../server/adapter/http/consoleV2HttpDto';
import { ServerOperationUnsupportedKindError } from '../../usecase/adapter-interface/serverGateway';
import {
  createHttpServerGateway,
  OPERATION_ATTEMPT_TIMEOUT_MILLISECONDS,
  READ_REQUEST_TIMEOUT_MILLISECONDS,
  ServerGatewayContractError,
} from './httpServerGateway';

afterEach(() => {
  vi.useRealTimers();
});

const response = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const item = {
  projectItemId: 'item-1',
  kind: 'Issue' as const,
  number: 12,
  title: 'Issue title',
  status: 'Todo',
  storyOptionId: 'story-1',
  agent: 'agent-1',
  nextActionDate: '2026-12-25',
  nextActionHour: 9,
  updatedAt: '2026-12-25T00:00:00.000Z',
  isClosed: false,
  assigneeLogins: ['agent-1'],
  dependedIssueUrls: ['https://github.com/example/repo/issues/3'],
  statusLabelTargetStatus: 'Todo',
  hasStatusLabelMismatch: false,
  repositoryNameWithOwner: 'example/repo',
  createdAt: '2026-12-24T00:00:00.000Z',
  executiveSummary: 'Summary',
};

const createGateway = (fetchResponses: Array<Response | Error>) => {
  const requests: Request[] = [];
  const fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    requests.push(new Request(input, init));
    const next = fetchResponses.shift();
    if (next instanceof Error) throw next;
    if (!next) throw new Error('missing fake response');
    return next;
  };
  return {
    gateway: createHttpServerGateway({
      baseUrl: 'https://console.test',
      fetch,
    }),
    requests,
  };
};

describe('createHttpServerGateway readChangesAfter', () => {
  it.each([
    [
      'upToDate',
      response(200, { kind: 'upToDate', latestRevision: 4 }),
      { kind: 'upToDate', latestRevision: 4 },
    ],
    [
      'fullResyncRequired',
      response(200, {
        kind: 'fullResyncRequired',
        latestRevision: 7,
        reason: 'cursorOlderThanRetainedRange',
      }),
      {
        kind: 'fullResyncRequired',
        latestRevision: 7,
        reason: 'cursorOlderThanRetainedRange',
      },
    ],
    [
      'unknown project',
      response(404, { error: 'unknownProject' }),
      { kind: 'unknownProject' },
    ],
    [
      'invalid cursor',
      response(400, { error: 'invalidCursor' }),
      { kind: 'invalidCursorRevision' },
    ],
  ])('maps the %s response', async (_name, serverResponse, expected) => {
    const { gateway } = createGateway([serverResponse]);
    await expect(gateway.readChangesAfter('P 1', 3)).resolves.toEqual(expected);
  });

  it('maps changes and converts an upsert item to the UI shape', async () => {
    const { gateway, requests } = createGateway([
      response(200, {
        kind: 'changes',
        latestRevision: 2,
        entries: [
          { revision: 2, change: { kind: 'upsert', projectItem: item } },
          { revision: 3, change: { kind: 'delete', projectItemId: 'item-2' } },
        ],
      }),
    ]);
    await expect(gateway.readChangesAfter('P 1', 1)).resolves.toEqual({
      kind: 'changes',
      latestRevision: 2,
      entries: [
        {
          revision: 2,
          change: {
            kind: 'upsert',
            projectItem: {
              ...item,
              createdAt: new Date('2026-12-24T00:00:00.000Z'),
              nextActionDate: new Date('2026-12-25'),
              updatedAt: new Date('2026-12-25T00:00:00.000Z'),
            },
          },
        },
        { revision: 3, change: { kind: 'delete', projectItemId: 'item-2' } },
      ],
    });
    expect(requests[0].url).toBe(
      'https://console.test/v2/api/projects/P%201/changes?cursor=1',
    );
    expect(requests[0].credentials).toBe('same-origin');
  });

  it('maps an upsertProject change including project fields', async () => {
    const project = {
      pjcode: 'P',
      name: 'Project',
      githubProjectUrl: 'https://github.com/example/project',
      agentOptions: [
        { agentOptionId: 'agent-1', name: 'Agent', color: '#fff' },
      ],
    };
    const { gateway } = createGateway([
      response(200, {
        kind: 'changes',
        latestRevision: 4,
        entries: [{ revision: 4, change: { kind: 'upsertProject', project } }],
      }),
    ]);
    await expect(gateway.readChangesAfter('P', 3)).resolves.toEqual({
      kind: 'changes',
      latestRevision: 4,
      entries: [{ revision: 4, change: { kind: 'upsertProject', project } }],
    });
  });

  it.each([
    ['unexpected status', [response(500, {})], '500'],
    ['network failure', [new Error('offline')], 'offline'],
    ['malformed JSON', [new Response('{', { status: 200 })], 'JSON'],
    ['unknown response kind', [response(200, { kind: 'other' })], 'kind'],
  ])('rejects the %s response', async (_name, responses, message) => {
    const { gateway } = createGateway(responses);
    const result = gateway.readChangesAfter('P', 0);
    await expect(result).rejects.toThrow(message);
    await expect(result).rejects.toBeInstanceOf(ServerGatewayContractError);
  });

  it.each([
    {
      kind: 'upsertStory',
      story: {
        storyOptionId: 'story-2',
        name: 'New story',
        color: '#000',
        description: 'Description',
        order: 2,
      },
    },
    { kind: 'deleteStory', storyOptionId: 'story-2' },
  ] as const)(
    'maps the $kind change without dropping fields',
    async (change) => {
      const { gateway } = createGateway([
        response(200, {
          kind: 'changes',
          latestRevision: 3,
          entries: [{ revision: 3, change }],
        }),
      ]);
      await expect(gateway.readChangesAfter('P', 2)).resolves.toEqual({
        kind: 'changes',
        latestRevision: 3,
        entries: [{ revision: 3, change }],
      });
    },
  );
});

describe('createHttpServerGateway project item validation', () => {
  it.each([
    ['an unsupported kind', { ...item, kind: 'Milestone' }, 'kind'],
    ['a nullable status', { ...item, status: null }, 'status'],
    [
      'a missing required field',
      (() => {
        const missingField = { ...item } as Record<string, unknown>;
        delete missingField.isClosed;
        return missingField;
      })(),
      'isClosed',
    ],
  ])(
    'rejects %s with a named contract error',
    async (_caseName, projectItem, field) => {
      const { gateway } = createGateway([
        response(200, {
          kind: 'changes',
          latestRevision: 1,
          entries: [{ revision: 1, change: { kind: 'upsert', projectItem } }],
        }),
      ]);
      const result = gateway.readChangesAfter('P', 0);
      await expect(result).rejects.toThrow(field);
      await expect(result).rejects.toBeInstanceOf(ServerGatewayContractError);
    },
  );
});

describe('createHttpServerGateway readFullSnapshot', () => {
  it('maps the server serializer snapshot including optional project fields', async () => {
    const serverSnapshot = consoleV2SnapshotBodyOf({
      latestRevision: 5,
      project: {
        pjcode: 'P',
        name: 'Project',
        githubProjectUrl: 'https://github.com/example/project',
        assigneeLogin: 'assignee-1',
        visibleAssigneeLogins: ['assignee-1', 'assignee-2'],
        workflowBlockerStoryName: null,
        statusOptions: [{ name: 'Todo', color: '#fff' }],
        agentOptions: [
          { agentOptionId: 'agent-1', name: 'Agent', color: '#fff' },
        ],
      },
      stories: [
        {
          storyOptionId: 'story-1',
          name: 'Story',
          color: '#fff',
          description: 'Description',
          order: 1,
        },
      ],
      projectItems: [item],
    });
    const { gateway } = createGateway([response(200, serverSnapshot)]);
    await expect(gateway.readFullSnapshot('P')).resolves.toEqual({
      kind: 'snapshot',
      latestRevision: 5,
      project: {
        pjcode: 'P',
        name: 'Project',
        githubProjectUrl: 'https://github.com/example/project',
        assigneeLogin: 'assignee-1',
        visibleAssigneeLogins: ['assignee-1', 'assignee-2'],
        workflowBlockerStoryName: null,
        statusOptions: [{ name: 'Todo', color: '#fff' }],
        agentOptions: [
          { agentOptionId: 'agent-1', name: 'Agent', color: '#fff' },
        ],
      },
      stories: [
        {
          storyOptionId: 'story-1',
          name: 'Story',
          color: '#fff',
          description: 'Description',
          order: 1,
        },
      ],
      projectItems: [
        {
          ...item,
          createdAt: new Date('2026-12-24T00:00:00.000Z'),
          nextActionDate: new Date('2026-12-25'),
          updatedAt: new Date('2026-12-25T00:00:00.000Z'),
        },
      ],
    });
  });

  it('maps an unknown project', async () => {
    const { gateway } = createGateway([
      response(404, { error: 'unknownProject' }),
    ]);
    await expect(gateway.readFullSnapshot('P')).resolves.toEqual({
      kind: 'unknownProject',
    });
  });

  it.each(['project', 'stories', 'projectItems'])(
    'names the missing %s field',
    async (field) => {
      const body: Record<string, unknown> = {
        latestRevision: 1,
        project: {},
        stories: [],
        projectItems: [],
      };
      delete body[field];
      const { gateway } = createGateway([response(200, body)]);
      const result = gateway.readFullSnapshot('P');
      await expect(result).rejects.toThrow(field);
      await expect(result).rejects.toBeInstanceOf(ServerGatewayContractError);
    },
  );
});

describe('createHttpServerGateway submitOperation', () => {
  it.each([
    ['applied', response(200, { kind: 'applied' }), { kind: 'applied' }],
    [
      'rejected',
      response(200, { kind: 'rejected', reason: 'closed' }),
      { kind: 'rejected', reason: 'closed' },
    ],
  ])(
    'maps an %s operation response',
    async (_name, serverResponse, expected) => {
      const { gateway } = createGateway([serverResponse]);
      await expect(
        gateway.submitOperation('P', {
          operationId: 'op-1',
          projectItemId: 'item-1',
          value: { kind: 'Close', isClosed: true },
        }),
      ).resolves.toEqual(expected);
    },
  );

  it.each([
    [400, { error: 'invalidOperation' }, 'invalidOperation'],
    [404, { kind: 'unknownProject' }, 'unknownProject'],
    [409, { kind: 'operationIdConflict' }, 'operationIdConflict'],
  ])(
    'maps operation verdict status %s to a rejected result',
    async (status, body, reason) => {
      const { gateway } = createGateway([response(status, body)]);
      await expect(
        gateway.submitOperation('P', {
          operationId: 'op-1',
          projectItemId: 'item-1',
          value: { kind: 'Close', isClosed: true },
        }),
      ).resolves.toEqual({ kind: 'rejected', reason });
    },
  );

  it('rejects a 501 operation response as a gateway contract error', async () => {
    const { gateway } = createGateway([
      response(501, { kind: 'unsupportedKind' }),
    ]);
    await expect(
      gateway.submitOperation('P', {
        operationId: 'op-1',
        projectItemId: 'item-1',
        value: { kind: 'Close', isClosed: true },
      }),
    ).rejects.toBeInstanceOf(ServerGatewayContractError);
  });

  it('maps a 501 unsupportedKind operation response to the unsupported-kind error', async () => {
    const { gateway } = createGateway([
      response(501, {
        kind: 'unsupportedKind',
        operationKind: 'ReviewComment',
      }),
    ]);
    await expect(
      gateway.submitOperation('P', {
        operationId: 'op-1',
        projectItemId: 'item-1',
        value: {
          kind: 'ReviewComment',
          path: 'src/a.ts',
          line: 1,
          side: 'RIGHT',
          body: 'x',
        },
      }),
    ).rejects.toBeInstanceOf(ServerOperationUnsupportedKindError);
  });

  it('sends the operation id as the body value and idempotency key', async () => {
    const { gateway, requests } = createGateway([
      response(200, { kind: 'applied' }),
    ]);
    await gateway.submitOperation('P', {
      operationId: 'op-1',
      projectItemId: 'item-1',
      value: { kind: 'Close', isClosed: true },
    });
    expect(requests[0].method).toBe('POST');
    expect(requests[0].headers.get('content-type')).toBe('application/json');
    expect(requests[0].headers.get('idempotency-key')).toBe('op-1');
    expect(await requests[0].json()).toEqual({
      operationId: 'op-1',
      kind: 'Close',
      projectItemId: 'item-1',
      value: { kind: 'Close', isClosed: true },
    });
  });

  it('returns notReached for a network failure', async () => {
    const { gateway } = createGateway([new Error('offline')]);
    await expect(
      gateway.submitOperation('P', {
        operationId: 'op-1',
        projectItemId: 'item-1',
        value: { kind: 'Close', isClosed: true },
      }),
    ).resolves.toEqual({ kind: 'notReached' });
  });

  it('aborts an unanswered operation request at the attempt timeout', async () => {
    vi.useFakeTimers();
    let request: Request | undefined;
    let resolveFetch: ((value: Response) => void) | undefined;
    const fetch = async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      request = new Request(input, init);
      return new Promise((resolve) => {
        resolveFetch = resolve;
      });
    };
    const gateway = createHttpServerGateway({
      baseUrl: 'https://console.test',
      fetch,
    });
    const submission = gateway.submitOperation('P', {
      operationId: 'op-1',
      projectItemId: 'item-1',
      value: { kind: 'Close', isClosed: true },
    });
    await vi.advanceTimersByTimeAsync(OPERATION_ATTEMPT_TIMEOUT_MILLISECONDS);
    expect(request?.signal.aborted).toBe(true);
    resolveFetch?.(response(200, { kind: 'applied' }));
    await expect(submission).resolves.toEqual({ kind: 'applied' });
  });

  it('keeps an operation answer that arrives after a 2 second round trip and sends it once', async () => {
    vi.useFakeTimers();
    const requests: Request[] = [];
    const fetch = async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      requests.push(new Request(input, init));
      return new Promise<Response>((resolve, reject) => {
        const answer = setTimeout(
          () => resolve(response(200, { kind: 'applied' })),
          2000,
        );
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(answer);
          reject(new Error('aborted'));
        });
      });
    };
    const gateway = createHttpServerGateway({
      baseUrl: 'https://console.test',
      fetch,
    });
    const submission = gateway.submitOperation('P', {
      operationId: 'op-1',
      projectItemId: 'item-1',
      value: { kind: 'Close', isClosed: true },
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(requests).toHaveLength(1);
    await expect(submission).resolves.toEqual({ kind: 'applied' });
  });

  it('sends an aborted operation again with the same idempotency key', async () => {
    vi.useFakeTimers();
    const requests: Request[] = [];
    const fetch = async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      requests.push(new Request(input, init));
      return requests.length === 1
        ? new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new Error('aborted')),
            );
          })
        : response(200, { kind: 'applied' });
    };
    const gateway = createHttpServerGateway({
      baseUrl: 'https://console.test',
      fetch,
    });
    const submission = gateway.submitOperation('P', {
      operationId: 'op-1',
      projectItemId: 'item-1',
      value: { kind: 'Close', isClosed: true },
    });
    await vi.runAllTimersAsync();
    expect(requests).toHaveLength(2);
    expect(
      requests.map((request) => request.headers.get('idempotency-key')),
    ).toEqual(['op-1', 'op-1']);
    await expect(submission).resolves.toEqual({ kind: 'applied' });
  });

  it('aborts an unanswered read request so a sync pass can end', async () => {
    vi.useFakeTimers();
    let request: Request | undefined;
    const fetch = async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      request = new Request(input, init);
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new Error('aborted')),
        );
      });
    };
    const gateway = createHttpServerGateway({
      baseUrl: 'https://console.test',
      fetch,
    });
    const read = gateway.readChangesAfter('P', 0).catch((error) => error);
    await vi.advanceTimersByTimeAsync(READ_REQUEST_TIMEOUT_MILLISECONDS - 1);
    expect(request?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(READ_REQUEST_TIMEOUT_MILLISECONDS);
    expect(request?.signal.aborted).toBe(true);
    await expect(read).resolves.toBeInstanceOf(Error);
    vi.useRealTimers();
  });

  it('keeps a full snapshot answer that arrives after 5 seconds', async () => {
    vi.useFakeTimers();
    const fetch = async (
      _input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> =>
      new Promise((resolve, reject) => {
        const timeout = setTimeout(
          () =>
            resolve(
              response(200, {
                latestRevision: 1,
                project: {
                  pjcode: 'P',
                  name: 'Project',
                  githubProjectUrl: 'https://github.com/example/project',
                  assigneeLogin: 'assignee-1',
                  statusOptions: [],
                  agentOptions: [],
                },
                stories: [],
                projectItems: [],
              }),
            ),
          6000,
        );
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(timeout);
          reject(new Error('aborted'));
        });
      });
    const gateway = createHttpServerGateway({
      baseUrl: 'https://console.test',
      fetch,
    });
    const read = gateway.readFullSnapshot('P');
    await vi.advanceTimersByTimeAsync(6000);
    await expect(read).resolves.toMatchObject({
      kind: 'snapshot',
      latestRevision: 1,
    });
  });

  it('returns notReached for a temporarily unavailable operation endpoint', async () => {
    const { gateway } = createGateway([response(503, {})]);
    await expect(
      gateway.submitOperation('P', {
        operationId: 'op-1',
        projectItemId: 'item-1',
        value: { kind: 'Close', isClosed: true },
      }),
    ).resolves.toEqual({ kind: 'notReached' });
  });

  it.each([401, 405, 422, 500])(
    'throws for operation status %s outside the server contract',
    async (status) => {
      const { gateway } = createGateway([response(status, {})]);
      await expect(
        gateway.submitOperation('P', {
          operationId: 'op-1',
          projectItemId: 'item-1',
          value: { kind: 'Close', isClosed: true },
        }),
      ).rejects.toThrow(String(status));
    },
  );

  it('throws for a 200 response with an invalid operation body', async () => {
    const { gateway } = createGateway([response(200, { kind: 'unknown' })]);
    await expect(
      gateway.submitOperation('P', {
        operationId: 'op-1',
        projectItemId: 'item-1',
        value: { kind: 'Close', isClosed: true },
      }),
    ).rejects.toBeInstanceOf(ServerGatewayContractError);
  });
});
