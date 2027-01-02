import { describe, expect, it, vi } from 'vitest';
import type { ProjectItemDetail } from '../../domain/ProjectItemDetail';
import { createHttpServerProjectItemDetailGateway } from './httpServerProjectItemDetailGateway';

const response = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const body = {
  projectItemId: 'item/a',
  url: 'https://github.com/example/repository/issues/7',
  title: 'Issue title',
  body: 'Issue body',
  labels: ['bug'],
  state: 'closed',
  stateReason: 'not_planned',
  comments: [
    {
      commentId: 'comment-1',
      author: 'owner',
      body: 'Comment body',
      createdAt: '2026-12-24T00:00:00.000Z',
    },
  ],
  crossReferences: [
    {
      referencedAt: '2026-12-23T00:00:00.000Z',
      source: {
        kind: 'Issue',
        repositoryNameWithOwner: 'example/other',
        number: 8,
        title: 'Other issue',
        state: 'open',
        stateReason: null,
        url: 'https://github.com/example/other/issues/8',
      },
    },
  ],
  pullRequest: null,
  relatedPullRequests: [],
  issueOperationsEnabled: true,
  updatedAt: '2026-12-24T01:02:03.000Z',
};

describe('createHttpServerProjectItemDetailGateway', () => {
  it('requests encoded path segments with the access token and maps all dates and comments', async () => {
    let request: { input: RequestInfo | URL; init?: RequestInit } | undefined;
    const fetchRequest = (input: RequestInfo | URL, init?: RequestInit) => {
      request = { input, init };
      return Promise.resolve(response(200, body));
    };
    const gateway = createHttpServerProjectItemDetailGateway(
      fetchRequest,
      'secret token',
    );

    await expect(
      gateway.readProjectItemDetail('project/a', 'item/a'),
    ).resolves.toEqual({
      kind: 'found',
      detail: {
        projectItemId: 'item/a',
        body: 'Issue body',
        updatedAt: new Date('2026-12-24T01:02:03.000Z'),
        url: body.url,
        title: body.title,
        labels: body.labels,
        state: 'closed',
        stateReason: 'not_planned',
        issueOperationsEnabled: true,
        crossReferences: [
          {
            referencedAt: new Date('2026-12-23T00:00:00.000Z'),
            source: {
              kind: 'Issue',
              repositoryNameWithOwner: 'example/other',
              number: 8,
              title: 'Other issue',
              state: 'open',
              stateReason: null,
              url: 'https://github.com/example/other/issues/8',
            },
          },
        ],
        pullRequest: null,
        relatedPullRequests: [],
      } satisfies ProjectItemDetail,
      comments: [
        {
          commentId: 'comment-1',
          projectItemId: 'item/a',
          author: 'owner',
          body: 'Comment body',
          createdAt: new Date('2026-12-24T00:00:00.000Z'),
        },
      ],
    });
    expect(request).toEqual({
      input:
        '/v2/api/projects/project%2Fa/items/item%2Fa/detail?k=secret%20token',
      init: { credentials: 'same-origin' },
    });
  });

  it('maps 404, rate limits, server failures, and network failures to the contract', async () => {
    const cases = [
      { status: 404, expected: { kind: 'notFound' } },
      { status: 429, expected: { kind: 'notReached' } },
      { status: 500, expected: { kind: 'notReached' } },
      { status: 502, expected: { kind: 'notReached' } },
    ];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      for (const testCase of cases) {
        const gateway = createHttpServerProjectItemDetailGateway(
          () => Promise.resolve(response(testCase.status, {})),
          'token',
        );
        await expect(
          gateway.readProjectItemDetail('project-a', 'item-a'),
        ).resolves.toEqual(testCase.expected);
      }
      const gateway = createHttpServerProjectItemDetailGateway(async () => {
        throw new Error('offline');
      }, 'token');
      await expect(
        gateway.readProjectItemDetail('project-a', 'item-a'),
      ).resolves.toEqual({ kind: 'notReached' });
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('throws with the status for other non-OK responses', async () => {
    for (const status of [201, 400, 401]) {
      const gateway = createHttpServerProjectItemDetailGateway(
        () => Promise.resolve(response(status, {})),
        'token',
      );
      await expect(
        gateway.readProjectItemDetail('project-a', 'item-a'),
      ).rejects.toThrow(String(status));
    }
  });

  it('rejects malformed response fields by naming the field', async () => {
    const invalidBodies = [
      { field: 'projectItemId', body: { ...body, projectItemId: '' } },
      {
        field: 'issueOperationsEnabled',
        body: { ...body, issueOperationsEnabled: undefined },
      },
      {
        field: 'issueOperationsEnabled',
        body: { ...body, issueOperationsEnabled: 'true' },
      },
      { field: 'updatedAt', body: { ...body, updatedAt: 'invalid' } },
      {
        field: 'comments',
        body: { ...body, comments: [{ ...body.comments[0], author: 3 }] },
      },
      {
        field: 'crossReferences',
        body: {
          ...body,
          crossReferences: [
            { ...body.crossReferences[0], referencedAt: 'invalid' },
          ],
        },
      },
      {
        field: 'pullRequest',
        body: {
          ...body,
          pullRequest: { mergeStatus: null, files: [], commits: [{ sha: 3 }] },
        },
      },
    ];
    for (const testCase of invalidBodies) {
      const gateway = createHttpServerProjectItemDetailGateway(
        () => Promise.resolve(response(200, testCase.body)),
        'token',
      );
      await expect(
        gateway.readProjectItemDetail('project-a', 'item-a'),
      ).rejects.toThrow(testCase.field);
    }
  });
});
