import { describe, expect, it } from 'vitest';
import { createHttpProjectPreparationLimitGateway } from './httpProjectPreparationLimitGateway';

const response = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('createHttpProjectPreparationLimitGateway', () => {
  it('requests the V2 project list with same-origin credentials and maps a valid response', async () => {
    let request: { input: RequestInfo | URL; init?: RequestInit } | undefined;
    const fetchRequest = (input: RequestInfo | URL, init?: RequestInit) => {
      request = { input, init };
      return Promise.resolve(
        response(200, {
          projects: [
            { pjcode: 'project-a', maximumPreparingIssuesCount: 4 },
            {
              pjcode: 'project-b',
              maximumPreparingIssuesCount: null,
              repositoryNameWithOwner: 'owner/repository',
            },
            {
              pjcode: 'project-c',
              maximumPreparingIssuesCount: 1,
              repositoryNameWithOwner: null,
            },
          ],
        }),
      );
    };
    const gateway = createHttpProjectPreparationLimitGateway(fetchRequest);

    await expect(gateway.readProjectPreparationLimits()).resolves.toEqual({
      kind: 'read',
      projects: [
        { pjcode: 'project-a', maximumPreparingIssuesCount: 4 },
        {
          pjcode: 'project-b',
          maximumPreparingIssuesCount: null,
          repositoryNameWithOwner: 'owner/repository',
        },
        { pjcode: 'project-c', maximumPreparingIssuesCount: 1 },
      ],
    });
    expect(request).toEqual({
      input: '/v2/api/projects',
      init: { credentials: 'same-origin' },
    });
  });

  it('maps network failures and gateway statuses to notReached', async () => {
    const cases = [
      {
        name: 'network failure',
        fetchRequest: async () => {
          throw new Error('offline');
        },
      },
      ...[502, 503, 504].map((status) => ({
        name: `status ${status}`,
        fetchRequest: () => Promise.resolve(response(status, {})),
      })),
    ];

    for (const testCase of cases) {
      const gateway = createHttpProjectPreparationLimitGateway(
        testCase.fetchRequest,
      );

      await expect(gateway.readProjectPreparationLimits()).resolves.toEqual({
        kind: 'notReached',
      });
    }
  });

  it('rejects every other non-200 status with the status in the error', async () => {
    const statuses = [201, 400, 401, 404, 500];

    for (const status of statuses) {
      const gateway = createHttpProjectPreparationLimitGateway(() =>
        Promise.resolve(response(status, {})),
      );

      await expect(gateway.readProjectPreparationLimits()).rejects.toThrow(
        String(status),
      );
    }
  });

  it('rejects 200 responses whose body is not the required project list', async () => {
    const invalidBodies = [
      null,
      {},
      { projects: [{ pjcode: '', maximumPreparingIssuesCount: 1 }] },
      { projects: [{ pjcode: 'project-a', maximumPreparingIssuesCount: -1 }] },
      { projects: [{ pjcode: 'project-a', maximumPreparingIssuesCount: 1.5 }] },
      { projects: [{ pjcode: 'project-a', maximumPreparingIssuesCount: '1' }] },
      { projects: [{ pjcode: 'project-a' }] },
      {
        projects: [
          {
            pjcode: 'project-a',
            maximumPreparingIssuesCount: 1,
            repositoryNameWithOwner: '',
          },
        ],
      },
    ];

    for (const body of invalidBodies) {
      const gateway = createHttpProjectPreparationLimitGateway(() =>
        Promise.resolve(response(200, body)),
      );

      await expect(gateway.readProjectPreparationLimits()).rejects.toThrow(
        Error,
      );
    }
  });
});
