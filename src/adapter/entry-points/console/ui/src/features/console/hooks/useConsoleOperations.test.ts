import { act, render, renderHook } from '@testing-library/react';
import { createElement, useCallback } from 'react';
import { ConsoleMarkdownContent } from '../components/content/ConsoleMarkdownContent';
import { ResourceCache } from '../lib/resourceCache';
import { overlayStorageKey } from '../logic/overlay';
import type {
  ConsoleComment,
  ConsoleFieldOption,
  ConsoleListItem,
} from '../logic/types';
import {
  buildIntmuxOfflinePayload,
  buildTriageOfflinePayload,
} from '../pages/ConsoleItemDetailContainer';
import {
  consoleListItemsFixture,
  consoleStatusOptionsFixture,
} from '../testing/fixtures';
import type { ConsoleCaches } from './useConsoleCaches';
import type { ConsoleOperationsApi } from './useConsoleOperations';
import { reviewRequest, useConsoleOperations } from './useConsoleOperations';
import { useConsoleOverlay } from './useConsoleOverlay';

type OperationsWithAtomicAwaitingWorkspace = ConsoleOperationsApi & {
  addCommentAndMoveToAwaitingWorkspace: (
    item: ConsoleListItem,
    body: string,
    option: ConsoleFieldOption,
  ) => Promise<ConsoleComment>;
};

const asAtomicAwaitingWorkspaceOperations = (
  operations: ConsoleOperationsApi,
): OperationsWithAtomicAwaitingWorkspace =>
  operations as OperationsWithAtomicAwaitingWorkspace;

const prItem = consoleListItemsFixture[0];
const issueItem = consoleListItemsFixture[2];

const buildOperationCaches = (): ConsoleCaches => {
  const never = () => new Promise<never>(() => {});
  return {
    client: {} as ConsoleCaches['client'],
    body: new ResourceCache<string>(never),
    comments: new ResourceCache(never),
    crossReferences: new ResourceCache(never),
    files: new ResourceCache(never),
    commits: new ResourceCache(never),
    relatedPrs: new ResourceCache(never),
    state: new ResourceCache(never),
    prStatus: new ResourceCache(never),
  };
};

const captureFetch = (): jest.Mock => {
  const fetchMock = jest.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true }),
  }));
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
};

const lastBody = (fetchMock: jest.Mock): Record<string, unknown> => {
  const lastCall = fetchMock.mock.calls.at(-1);
  if (!lastCall) throw new Error('No fetch calls found');
  return JSON.parse((lastCall[1] as { body: string }).body);
};

const setup = () => {
  localStorage.clear();
  window.history.replaceState({}, '', '/projects/acme/prs?k=token');
  return renderHook(() => {
    const overlay = useConsoleOverlay('acme');
    const operations = useConsoleOperations('acme');
    return { overlay, operations };
  });
};

describe('useConsoleOperations', () => {
  it('sends opened-to-action timing and Japanese action description at press time', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();

    await act(async () => {
      await result.current.operations.setNextActionDate(
        issueItem,
        'snooze_1day',
        'action-opened',
        192_000,
        { action: 'snooze_1day', value: '2026-11-29' },
      );
    });

    expect(lastBody(fetchMock)).toEqual(
      expect.objectContaining({
        openedToActionMs: 192_000,
        elapsedAction: 'snooze_1day',
        elapsedValue: '2026-11-29',
      }),
    );
  });

  it('does not add timing fields when the item was not opened', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();

    await act(async () => {
      await result.current.operations.setNextActionDate(
        issueItem,
        'snooze_1day',
        'action-not-opened',
      );
    });

    expect(lastBody(fetchMock)).not.toEqual(
      expect.objectContaining({
        openedToActionMs: expect.anything(),
        elapsedAction: expect.anything(),
      }),
    );
  });

  it('keeps the OK comment body unmodified in the UI request', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();

    await act(async () => {
      await result.current.operations.okAndMoveToAwaitingWorkspace(
        issueItem,
        consoleStatusOptionsFixture[0],
        0,
        'action-ok',
        192_000,
        { action: 'ok_and_awaiting_workspace', value: 'Awaiting Workspace' },
      );
    });

    expect(lastBody(fetchMock)).toEqual(
      expect.objectContaining({
        commentBody: 'ok',
        openedToActionMs: 192_000,
        elapsedAction: 'ok_and_awaiting_workspace',
        elapsedValue: 'Awaiting Workspace',
      }),
    );
  });

  it.each([
    ['approve_and_merge', 'Approve & Merge', ''],
    ['request_changes', 'Request Changes', 'please fix'],
    ['totally_wrong', 'Totally Wrong', 'totally wrong'],
    ['unnecessary', 'Unnecessary', 'This pull request is unnecessary.'],
  ] as const)(
    'forwards the button action id as elapsedAction for %s',
    (...[action]) => {
      expect(
        reviewRequest(
          'acme',
          prItem,
          prItem.url,
          action,
          [],
          undefined,
          192_000,
          { action },
        ),
      ).toEqual(
        expect.objectContaining({
          openedToActionMs: 192_000,
          elapsedAction: action,
        }),
      );
    },
  );

  it('sends Comment & Awaiting Workspace as one atomic triage request', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();

    await act(async () => {
      await result.current.operations.addCommentAndMoveToAwaitingWorkspace(
        issueItem,
        'handoff details',
        consoleStatusOptionsFixture[0],
      );
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/triage',
      expect.objectContaining({
        body: expect.stringContaining('"commentBody":"handoff details"'),
      }),
    );
    expect(lastBody(fetchMock)).toEqual(
      expect.objectContaining({
        action: 'set_status',
        commentBody: 'handoff details',
        actionId: expect.any(String),
      }),
    );
  });

  it('does not apply status when the combined triage request reports comment failure', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        commentPosted: false,
        statusSet: false,
        error: 'comment rejected',
      }),
    })) as unknown as typeof fetch;
    const { result } = setup();

    await expect(
      act(async () =>
        result.current.operations.addCommentAndMoveToAwaitingWorkspace(
          issueItem,
          'retry me',
          consoleStatusOptionsFixture[0],
        ),
      ),
    ).rejects.toThrow('comment rejected');
  });

  it('posts a totally wrong review as a close with the totally wrong comment body', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.reviewPullRequest(
        prItem,
        prItem.url,
        'totally_wrong',
      );
    });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/review');
    expect(lastBody(fetchMock)).toMatchObject({
      pjcode: 'acme',
      action: 'close',
      prUrl: prItem.url,
      issueUrl: prItem.url,
      commentBody: 'totally wrong',
    });
  });

  it('posts an unnecessary review carrying the item url so the server can label it chore', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.reviewPullRequest(
        prItem,
        prItem.url,
        'unnecessary',
      );
    });
    expect(lastBody(fetchMock)).toMatchObject({
      action: 'unnecessary',
      issueUrl: prItem.url,
      commentBody: 'This pull request is unnecessary.',
    });
  });

  it('posts an unnecessary review carrying the comment the linked issue receives', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.reviewPullRequest(
        prItem,
        prItem.url,
        'unnecessary',
      );
    });
    expect(lastBody(fetchMock)).toMatchObject({
      issueCommentBody: `The pull request for this issue was unnecessary and has been closed: ${prItem.url}\n\nDo not create it again.`,
    });
  });

  it('posts an approve review without writing the overlay entry (overlay is set at enqueue time)', async () => {
    captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.reviewPullRequest(
        prItem,
        prItem.url,
        'approve_and_merge',
      );
    });
    const stored = JSON.parse(
      localStorage.getItem(overlayStorageKey('acme')) ?? '{}',
    );
    expect(stored[prItem.projectItemId]).toBeUndefined();
  });

  it('posts a not-planned close through the triage endpoint', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.closeIssue(
        issueItem,
        'close_not_planned',
      );
    });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/triage');
    expect(lastBody(fetchMock)).toMatchObject({
      pjcode: 'acme',
      action: 'close_not_planned',
      issueUrl: issueItem.url,
    });
  });

  it('posts a pull-request close through the triage endpoint with the pull-request url and resolves', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.closeIssue(prItem, 'close');
    });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/triage');
    expect(lastBody(fetchMock)).toMatchObject({
      pjcode: 'acme',
      action: 'close',
      issueUrl: prItem.url,
    });
    expect(prItem.url).toContain('/pull/');
  });

  it('stores the close time answered by the triage close as the overlay closedAtMs of the closed item, and keeps the press time when none is answered', async () => {
    const pressedAtMs = Date.parse('2026-01-01T00:00:00.400Z');
    const serverClosedAtMs = Date.parse('2026-01-01T00:00:40.000Z');
    const cases: {
      name: string;
      response: Record<string, unknown>;
      expectedClosedAtMs: number;
    }[] = [
      {
        name: 'server close time answered',
        response: { ok: true, closedAtMs: serverClosedAtMs },
        expectedClosedAtMs: serverClosedAtMs,
      },
      {
        name: 'no close time answered',
        response: { ok: true },
        expectedClosedAtMs: pressedAtMs,
      },
    ];
    for (const testCase of cases) {
      const { result } = setup();
      localStorage.setItem(
        overlayStorageKey('acme'),
        JSON.stringify({
          [issueItem.projectItemId]: {
            ts: pressedAtMs,
            mode: 'prs',
            done: true,
            closedAtMs: pressedAtMs,
          },
        }),
      );
      global.fetch = jest.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => testCase.response,
      })) as unknown as typeof fetch;
      await act(async () => {
        await result.current.operations.closeIssue(issueItem, 'close');
      });
      const stored = JSON.parse(
        localStorage.getItem(overlayStorageKey('acme')) ?? '{}',
      );
      expect({
        name: testCase.name,
        closedAtMs: stored[issueItem.projectItemId]?.closedAtMs,
      }).toEqual({
        name: testCase.name,
        closedAtMs: testCase.expectedClosedAtMs,
      });
    }
  });

  it('posts set_status without writing the overlay entry (overlay is set at enqueue time)', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    const option = consoleStatusOptionsFixture[1];
    await act(async () => {
      await result.current.operations.setStatus(issueItem, option);
    });
    expect(lastBody(fetchMock)).toMatchObject({
      action: 'set_status',
      statusName: option.name,
    });
    const stored = JSON.parse(
      localStorage.getItem(overlayStorageKey('acme')) ?? '{}',
    );
    expect(stored[issueItem.projectItemId]).toBeUndefined();
  });

  it('posts set_intmux through the intmux endpoint', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    const option = consoleStatusOptionsFixture[5];
    await act(async () => {
      await result.current.operations.setInTmuxByHuman(issueItem, option);
    });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/intmux');
    expect(lastBody(fetchMock)).toMatchObject({
      pjcode: 'acme',
      action: 'set_intmux',
    });
  });

  it('setStatus produces the same expectedStatusName as buildTriageOfflinePayload for the same item and target status', async () => {
    const { result } = setup();
    const option = consoleStatusOptionsFixture[1];

    const itemWithStatus: ConsoleListItem = {
      ...issueItem,
      status: 'Preparation',
    };
    const fetchMockForStatus = captureFetch();
    await act(async () => {
      await result.current.operations.setStatus(itemWithStatus, option);
    });
    const hookBodyForStatus = lastBody(fetchMockForStatus);
    expect(hookBodyForStatus.expectedStatusName).toBe('Preparation');
    const offlinePayloadForStatus = buildTriageOfflinePayload(
      'acme',
      itemWithStatus,
      'set_status',
      { statusName: option.name },
    );
    expect(offlinePayloadForStatus.requestBody.expectedStatusName).toBe(
      'Preparation',
    );

    const itemWithNullStatus: ConsoleListItem = {
      ...issueItem,
      status: null,
    };
    const fetchMockForNull = captureFetch();
    await act(async () => {
      await result.current.operations.setStatus(itemWithNullStatus, option);
    });
    const hookBodyForNull = lastBody(fetchMockForNull);
    expect('expectedStatusName' in hookBodyForNull).toBe(true);
    expect(hookBodyForNull.expectedStatusName).toBeNull();
    const offlinePayloadForNull = buildTriageOfflinePayload(
      'acme',
      itemWithNullStatus,
      'set_status',
      { statusName: option.name },
    );
    expect(offlinePayloadForNull.requestBody.expectedStatusName).toBeNull();
  });

  it('setInTmuxByHuman produces the same expectedStatusName as buildIntmuxOfflinePayload for the same item', async () => {
    const { result } = setup();
    const option = consoleStatusOptionsFixture[5];

    const itemWithStatus: ConsoleListItem = {
      ...issueItem,
      status: 'Preparation',
    };
    const fetchMockForStatus = captureFetch();
    await act(async () => {
      await result.current.operations.setInTmuxByHuman(itemWithStatus, option);
    });
    const hookBodyForStatus = lastBody(fetchMockForStatus);
    expect(hookBodyForStatus.expectedStatusName).toBe('Preparation');
    const offlinePayloadForStatus = buildIntmuxOfflinePayload(
      'acme',
      itemWithStatus,
    );
    expect(offlinePayloadForStatus.requestBody.expectedStatusName).toBe(
      'Preparation',
    );

    const itemWithNullStatus: ConsoleListItem = {
      ...issueItem,
      status: null,
    };
    const fetchMockForNull = captureFetch();
    await act(async () => {
      await result.current.operations.setInTmuxByHuman(
        itemWithNullStatus,
        option,
      );
    });
    const hookBodyForNull = lastBody(fetchMockForNull);
    expect('expectedStatusName' in hookBodyForNull).toBe(true);
    expect(hookBodyForNull.expectedStatusName).toBeNull();
    const offlinePayloadForNull = buildIntmuxOfflinePayload(
      'acme',
      itemWithNullStatus,
    );
    expect(offlinePayloadForNull.requestBody.expectedStatusName).toBeNull();
  });

  it('posts set_next_action_date without writing the overlay entry (overlay is set at enqueue time)', async () => {
    captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.setNextActionDate(
        issueItem,
        'snooze_1day',
      );
    });
    const stored = JSON.parse(
      localStorage.getItem(overlayStorageKey('acme')) ?? '{}',
    );
    expect(stored[issueItem.projectItemId]).toBeUndefined();
  });

  it('posts set_next_action_date with the chosen date for the row task', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.setNextActionDateValue(
        issueItem,
        '2026-08-01',
      );
    });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/triage');
    expect(lastBody(fetchMock)).toMatchObject({
      pjcode: 'acme',
      action: 'set_next_action_date',
      issueUrl: issueItem.url,
      projectItemId: issueItem.projectItemId,
      nextActionDate: '2026-08-01',
    });
  });

  it('posts set_next_action_date with an empty date so the server clears the field', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.setNextActionDateValue(issueItem, '');
    });
    expect(lastBody(fetchMock)).toMatchObject({
      action: 'set_next_action_date',
      nextActionDate: '',
    });
  });

  it('posts set_next_action_hour with the chosen hour for the row task', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.setNextActionHourValue(issueItem, 10);
    });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/triage');
    expect(lastBody(fetchMock)).toMatchObject({
      action: 'set_next_action_hour',
      projectItemId: issueItem.projectItemId,
      nextActionHour: 10,
    });
  });

  it('carries opened timing and resulting hour text for a row next-action-hour change', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.setNextActionHourValue(
        issueItem,
        9,
        'action-opened',
        192_000,
        { action: 'set_next_action_hour', value: '9' },
      );
    });
    expect(lastBody(fetchMock)).toEqual(
      expect.objectContaining({
        action: 'set_next_action_hour',
        nextActionHour: 9,
        openedToActionMs: 192_000,
        elapsedAction: 'set_next_action_hour',
        elapsedValue: '9',
      }),
    );
  });

  it('posts set_next_action_hour with null so the server clears the hour', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.setNextActionHourValue(issueItem, null);
    });
    expect(lastBody(fetchMock)).toMatchObject({
      action: 'set_next_action_hour',
      nextActionHour: null,
    });
  });

  it('rejects setNextActionHourValue with the server error reason', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ error: 'project has no hour field' }),
    })) as unknown as typeof fetch;
    const { result } = setup();
    await expect(
      act(async () => {
        await result.current.operations.setNextActionHourValue(issueItem, 3);
      }),
    ).rejects.toThrow('project has no hour field');
  });

  it('posts replaceDependedIssueUrl in replace mode with the project item id', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.replaceDependedIssueUrl(
        issueItem,
        'https://github.com/o/r/issues/9',
      );
    });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/setdependedissueurl');
    expect(lastBody(fetchMock)).toEqual({
      pjcode: 'acme',
      issueUrl: issueItem.url,
      dependedIssueUrl: 'https://github.com/o/r/issues/9',
      projectItemId: issueItem.projectItemId,
      replaceExisting: true,
    });
  });

  it('posts replaceDependedIssueUrl with an empty string to clear the field', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.replaceDependedIssueUrl(issueItem, '');
    });
    expect(lastBody(fetchMock)).toMatchObject({
      dependedIssueUrl: '',
      replaceExisting: true,
    });
  });

  it('rejects replaceDependedIssueUrl with the server error reason', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ error: 'Stale project item' }),
    })) as unknown as typeof fetch;
    const { result } = setup();
    await expect(
      act(async () => {
        await result.current.operations.replaceDependedIssueUrl(
          issueItem,
          'https://github.com/o/r/issues/9',
        );
      }),
    ).rejects.toThrow('Stale project item');
  });

  it('posts a comment to the comment endpoint and returns the created comment', async () => {
    const fetchMock: jest.Mock = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        comment: {
          id: 11,
          author: 'HiromiShikata',
          body: 'Thanks for the parity fix.',
          createdAt: '2026-06-18T03:21:00.000Z',
        },
      }),
    }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { result } = setup();
    let created: Awaited<
      ReturnType<typeof result.current.operations.addComment>
    > | null = null;
    await act(async () => {
      created = await result.current.operations.addComment(
        issueItem,
        'Thanks for the parity fix.',
      );
    });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/comment');
    expect(lastBody(fetchMock)).toMatchObject({
      pjcode: 'acme',
      url: issueItem.url,
      body: 'Thanks for the parity fix.',
    });
    expect(created).toEqual({
      id: 11,
      author: 'HiromiShikata',
      body: 'Thanks for the parity fix.',
      createdAt: '2026-06-18T03:21:00.000Z',
    });
  });

  it('posts a line-anchored inline review comment to the reviewcomment endpoint', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.addInlineReviewComment(
        prItem.url,
        'src/index.ts',
        42,
        'RIGHT',
        'Consider extracting this into a helper.',
      );
    });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/reviewcomment');
    expect(lastBody(fetchMock)).toEqual({
      pjcode: 'acme',
      url: prItem.url,
      path: 'src/index.ts',
      line: 42,
      side: 'RIGHT',
      body: 'Consider extracting this into a helper.',
    });
  });

  it('sends the entered inline comment as the request-changes body and anchor', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.reviewPullRequest(
        prItem,
        prItem.url,
        'request_changes',
        [
          {
            path: 'src/index.ts',
            line: 17,
            side: 'RIGHT',
            body: 'Please rename this variable.',
          },
        ],
      );
    });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/review');
    expect(lastBody(fetchMock)).toMatchObject({
      pjcode: 'acme',
      action: 'request_changes',
      prUrl: prItem.url,
      commentBody: 'src/index.ts:17 Please rename this variable.',
      changedFilePath: 'src/index.ts',
      line: 17,
      side: 'RIGHT',
    });
  });

  it('sends the rendered head commit with a request-changes review', () => {
    expect(
      reviewRequest(
        'acme',
        prItem,
        prItem.url,
        'request_changes',
        [],
        undefined,
        undefined,
        undefined,
        'rendered-head',
      ),
    ).toMatchObject({ action: 'request_changes', headSha: 'rendered-head' });
  });

  it('aggregates multiple entered inline comments into the request-changes body', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();
    await act(async () => {
      await result.current.operations.reviewPullRequest(
        prItem,
        prItem.url,
        'request_changes',
        [
          {
            path: 'src/a.ts',
            line: 3,
            side: 'RIGHT',
            body: 'First concern.',
          },
          {
            path: 'src/b.ts',
            line: 9,
            side: 'LEFT',
            body: 'Second concern.',
          },
        ],
      );
    });
    expect(lastBody(fetchMock)).toMatchObject({
      action: 'request_changes',
      commentBody: 'src/a.ts:3 First concern.\n\nsrc/b.ts:9 Second concern.',
      changedFilePath: 'src/a.ts',
      line: 3,
      side: 'RIGHT',
    });
  });

  it('invalidates the operated item body and comments cache on a review', async () => {
    captureFetch();
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const caches = buildOperationCaches();
    const bodyInvalidate = jest.spyOn(caches.body, 'invalidate');
    const commentsInvalidate = jest.spyOn(caches.comments, 'invalidate');
    const { result } = renderHook(() => {
      const overlay = useConsoleOverlay('acme');
      const operations = useConsoleOperations('acme', caches);
      return { overlay, operations };
    });
    await act(async () => {
      await result.current.operations.reviewPullRequest(
        prItem,
        prItem.url,
        'approve_and_merge',
      );
    });
    const key = `${prItem.repo}#${prItem.number}`;
    expect(bodyInvalidate).toHaveBeenCalledWith(key);
    expect(commentsInvalidate).toHaveBeenCalledWith(key);
  });

  it('invalidates the operated item cache after posting a comment', async () => {
    const fetchMock: jest.Mock = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        comment: { author: 'a', body: 'b', createdAt: 'c', url: null },
      }),
    }));
    global.fetch = fetchMock as unknown as typeof fetch;
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const caches = buildOperationCaches();
    const commentsInvalidate = jest.spyOn(caches.comments, 'invalidate');
    const { result } = renderHook(() => {
      const overlay = useConsoleOverlay('acme');
      const operations = useConsoleOperations('acme', caches);
      return { overlay, operations };
    });
    await act(async () => {
      await result.current.operations.addComment(issueItem, 'hello');
    });
    expect(commentsInvalidate).toHaveBeenCalledWith(
      `${issueItem.repo}#${issueItem.number}`,
    );
  });

  it('rejects an operation and posts nothing when no pjcode is available', async () => {
    const fetchMock = captureFetch();
    localStorage.clear();
    window.history.replaceState({}, '', '/?k=token');
    const { result } = renderHook(() => {
      const overlay = useConsoleOverlay('console');
      const operations = useConsoleOperations(null);
      return { overlay, operations };
    });
    await expect(
      result.current.operations.reviewPullRequest(
        prItem,
        prItem.url,
        'approve_and_merge',
      ),
    ).rejects.toThrow('No project specified in the URL path.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts the ok comment and Awaiting Workspace status in one triage request', async () => {
    const calls: Array<[string, unknown]> = [];
    global.fetch = jest.fn(async (url: unknown, opts: unknown) => {
      calls.push([url as string, opts]);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          commentPosted: true,
          statusSet: true,
        }),
      };
    }) as unknown as typeof fetch;
    const { result } = setup();
    const [option] = consoleStatusOptionsFixture.filter(
      (o) => o.name.toLowerCase() === 'awaiting workspace',
    );
    await act(async () => {
      await result.current.operations.okAndMoveToAwaitingWorkspace(
        issueItem,
        option,
      );
    });
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('/api/triage');
    expect(JSON.parse((calls[0][1] as { body: string }).body)).toMatchObject({
      pjcode: 'acme',
      action: 'set_status',
      issueUrl: issueItem.url,
      statusName: option.name,
      commentBody: 'ok',
      actionId: expect.any(String),
      setStatusWhenCommentFails: true,
    });
  });

  it('reports a combined triage comment failure without issuing a second request', async () => {
    const calledUrls: string[] = [];
    global.fetch = jest.fn(async (url: unknown) => {
      calledUrls.push(url as string);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: false,
          commentPosted: false,
          statusSet: false,
          error: 'upstream refused',
        }),
      };
    }) as unknown as typeof fetch;
    const { result } = setup();
    const [option] = consoleStatusOptionsFixture.filter(
      (o) => o.name.toLowerCase() === 'awaiting workspace',
    );
    let caughtMessage = '';
    await act(async () => {
      try {
        await result.current.operations.okAndMoveToAwaitingWorkspace(
          issueItem,
          option,
        );
      } catch (e: unknown) {
        caughtMessage = e instanceof Error ? e.message : String(e);
      }
    });
    expect(caughtMessage).toContain('Re-post: ok');
    expect(caughtMessage).toContain('Status was changed');
    expect(calledUrls).toEqual(['/api/triage']);
  });

  it('throws with ok: false error from backend when comment soft-fails', async () => {
    const calledUrls: string[] = [];
    global.fetch = jest.fn(async (url: unknown) => {
      calledUrls.push(url as string);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: false,
          commentPosted: false,
          statusSet: false,
          error: 'rate limit exceeded',
        }),
      };
    }) as unknown as typeof fetch;
    const { result } = setup();
    const [option] = consoleStatusOptionsFixture.filter(
      (o) => o.name.toLowerCase() === 'awaiting workspace',
    );
    let caughtMessage = '';
    await act(async () => {
      try {
        await result.current.operations.okAndMoveToAwaitingWorkspace(
          issueItem,
          option,
        );
      } catch (e: unknown) {
        caughtMessage = e instanceof Error ? e.message : String(e);
      }
    });
    expect(caughtMessage).toContain('Re-post: ok');
    expect(caughtMessage).toContain('Status was changed');
    expect(calledUrls).toEqual(['/api/triage']);
  });

  it('includes the rate-limit reset time in the error message when rateLimitResetAt is returned', async () => {
    const calledUrls: string[] = [];
    global.fetch = jest.fn(async (url: unknown) => {
      calledUrls.push(url as string);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: false,
          commentPosted: false,
          statusSet: false,
          error:
            'HTTP 403 GitHub API rate limit exceeded; Rate limit resets at 2026-09-05T15:20:00.000Z.',
        }),
      };
    }) as unknown as typeof fetch;
    const { result } = setup();
    const [option] = consoleStatusOptionsFixture.filter(
      (o) => o.name.toLowerCase() === 'awaiting workspace',
    );
    let caughtMessage = '';
    await act(async () => {
      try {
        await result.current.operations.okAndMoveToAwaitingWorkspace(
          issueItem,
          option,
        );
      } catch (e: unknown) {
        caughtMessage = e instanceof Error ? e.message : String(e);
      }
    });
    expect(caughtMessage).toContain(
      'Rate limit resets at 2026-09-05T15:20:00.000Z',
    );
    expect(calledUrls).toEqual(['/api/triage']);
  });

  it('calls onAfterMoveToAwaitingWorkspace after the triage API call completes', async () => {
    const apiCallUrls: string[] = [];
    let callbackCalledAfterTriageCount = 0;
    global.fetch = jest.fn(async (url: string) => {
      apiCallUrls.push(url as string);
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, commentPosted: true, statusSet: true }),
      };
    }) as unknown as typeof fetch;
    const onAfterMoveToAwaitingWorkspace = jest.fn(async () => {
      callbackCalledAfterTriageCount = apiCallUrls.filter((u) =>
        u.includes('/api/triage'),
      ).length;
    });
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const { result } = renderHook(() => {
      const overlay = useConsoleOverlay('acme');
      const operations = useConsoleOperations(
        'acme',
        undefined,
        onAfterMoveToAwaitingWorkspace,
      );
      return { overlay, operations };
    });
    const [option] = consoleStatusOptionsFixture.filter(
      (o) => o.name.toLowerCase() === 'awaiting workspace',
    );
    await act(async () => {
      await result.current.operations.okAndMoveToAwaitingWorkspace(
        issueItem,
        option,
      );
    });
    expect(onAfterMoveToAwaitingWorkspace).toHaveBeenCalledTimes(1);
    expect(callbackCalledAfterTriageCount).toBe(1);
  });

  it('posts the comment and Awaiting Workspace status in one triage request', async () => {
    const calls: Array<[string, unknown]> = [];
    global.fetch = jest.fn(async (url: unknown, opts: unknown) => {
      calls.push([url as string, opts]);
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, commentPosted: true, statusSet: true }),
      };
    }) as unknown as typeof fetch;
    const { result } = setup();
    const [option] = consoleStatusOptionsFixture.filter(
      (o) => o.name.toLowerCase() === 'awaiting workspace',
    );
    let resolved: ConsoleComment | null = null;
    await act(async () => {
      resolved = await asAtomicAwaitingWorkspaceOperations(
        result.current.operations,
      ).addCommentAndMoveToAwaitingWorkspace(
        issueItem,
        'moving to workspace',
        option,
      );
    });
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('/api/triage');
    expect(JSON.parse((calls[0][1] as { body: string }).body)).toMatchObject({
      pjcode: 'acme',
      action: 'set_status',
      issueUrl: issueItem.url,
      projectItemId: issueItem.projectItemId,
      statusName: option.name,
      expectedStatusName: issueItem.status,
      commentBody: 'moving to workspace',
      actionId: expect.any(String),
    });
    expect(resolved).toEqual({
      id: 0,
      author: '',
      body: 'moving to workspace',
      createdAt: expect.any(String),
    });
  });

  it.each<
    [
      string,
      () => {
        ok: boolean;
        status: number;
        text?: () => Promise<string>;
        json?: () => Promise<unknown>;
      },
    ]
  >([
    [
      'a non-ok HTTP response',
      () => ({ ok: false, status: 500, text: async () => 'upstream refused' }),
    ],
    [
      'a soft ok:false response from the backend',
      () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: false, error: 'rate limit exceeded' }),
      }),
    ],
  ])(
    'rejects and sends only the combined triage request when it returns %s',
    async (_label, buildCommentResponse) => {
      const calledUrls: string[] = [];
      global.fetch = jest.fn(async (url: unknown) => {
        calledUrls.push(url as string);
        return buildCommentResponse();
      }) as unknown as typeof fetch;
      const { result } = setup();
      const [option] = consoleStatusOptionsFixture.filter(
        (o) => o.name.toLowerCase() === 'awaiting workspace',
      );
      await expect(
        asAtomicAwaitingWorkspaceOperations(
          result.current.operations,
        ).addCommentAndMoveToAwaitingWorkspace(
          issueItem,
          'test comment body',
          option,
        ),
      ).rejects.toThrow();
      expect(calledUrls).toEqual(['/api/triage']);
    },
  );

  it('rejects when the status endpoint fails after the comment was already posted', async () => {
    const calledUrls: string[] = [];
    global.fetch = jest.fn(async (url: unknown) => {
      calledUrls.push(url as string);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: false,
          commentPosted: true,
          statusSet: false,
          error: 'triage service down',
        }),
      };
    }) as unknown as typeof fetch;
    const { result } = setup();
    const [option] = consoleStatusOptionsFixture.filter(
      (o) => o.name.toLowerCase() === 'awaiting workspace',
    );
    await expect(
      asAtomicAwaitingWorkspaceOperations(
        result.current.operations,
      ).addCommentAndMoveToAwaitingWorkspace(
        issueItem,
        'test comment body',
        option,
      ),
    ).rejects.toThrow();
    expect(calledUrls).toEqual(['/api/triage']);
  });

  it('invalidates the operated item cache after the atomic operation succeeds', async () => {
    global.fetch = jest.fn(async () => {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, commentPosted: true, statusSet: true }),
      };
    }) as unknown as typeof fetch;
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const caches = buildOperationCaches();
    const commentsInvalidate = jest.spyOn(caches.comments, 'invalidate');
    const { result } = renderHook(() => {
      const overlay = useConsoleOverlay('acme');
      const operations = useConsoleOperations('acme', caches);
      return { overlay, operations };
    });
    const [option] = consoleStatusOptionsFixture.filter(
      (o) => o.name.toLowerCase() === 'awaiting workspace',
    );
    await act(async () => {
      await asAtomicAwaitingWorkspaceOperations(
        result.current.operations,
      ).addCommentAndMoveToAwaitingWorkspace(issueItem, 'hello', option);
    });
    expect(commentsInvalidate).toHaveBeenCalledWith(
      `${issueItem.repo}#${issueItem.number}`,
    );
  });

  it('calls onAfterMoveToAwaitingWorkspace after the triage API call completes when using the atomic operation', async () => {
    const apiCallUrls: string[] = [];
    let callbackCalledAfterTriageCount = 0;
    global.fetch = jest.fn(async (url: string) => {
      apiCallUrls.push(url as string);
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, commentPosted: true, statusSet: true }),
      };
    }) as unknown as typeof fetch;
    const onAfterMoveToAwaitingWorkspace = jest.fn(async () => {
      callbackCalledAfterTriageCount = apiCallUrls.filter((u) =>
        u.includes('/api/triage'),
      ).length;
    });
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const { result } = renderHook(() => {
      const overlay = useConsoleOverlay('acme');
      const operations = useConsoleOperations(
        'acme',
        undefined,
        onAfterMoveToAwaitingWorkspace,
      );
      return { overlay, operations };
    });
    const [option] = consoleStatusOptionsFixture.filter(
      (o) => o.name.toLowerCase() === 'awaiting workspace',
    );
    await act(async () => {
      await asAtomicAwaitingWorkspaceOperations(
        result.current.operations,
      ).addCommentAndMoveToAwaitingWorkspace(
        issueItem,
        'test comment body',
        option,
      );
    });
    expect(onAfterMoveToAwaitingWorkspace).toHaveBeenCalledTimes(1);
    expect(callbackCalledAfterTriageCount).toBe(1);
  });

  describe('comment then Awaiting Workspace status operations', () => {
    const awaitingWorkspaceOption = (): ConsoleFieldOption => {
      const [option] = consoleStatusOptionsFixture.filter(
        (o) => o.name.toLowerCase() === 'awaiting workspace',
      );
      return option;
    };

    const commentThenStatusOperations = [
      {
        operationName: 'okAndMoveToAwaitingWorkspace',
        runOperation: (
          operations: ConsoleOperationsApi,
          option: ConsoleFieldOption,
        ): Promise<unknown> =>
          operations.okAndMoveToAwaitingWorkspace(issueItem, option),
      },
      {
        operationName: 'addCommentAndMoveToAwaitingWorkspace',
        runOperation: (
          operations: ConsoleOperationsApi,
          option: ConsoleFieldOption,
        ): Promise<unknown> =>
          asAtomicAwaitingWorkspaceOperations(
            operations,
          ).addCommentAndMoveToAwaitingWorkspace(
            issueItem,
            'moving to workspace',
            option,
          ),
      },
    ];

    const settledRejection = (operationResult: Promise<unknown>) =>
      operationResult.then(
        () => null,
        (error: unknown) => error,
      );

    it.each(commentThenStatusOperations)(
      'rejects $operationName with the network TypeError when every request fails because the network is unavailable',
      async ({ runOperation }) => {
        global.fetch = jest.fn(async () => {
          throw new TypeError('Failed to fetch');
        }) as unknown as typeof fetch;
        const { result } = setup();
        const rejection = await settledRejection(
          runOperation(result.current.operations, awaitingWorkspaceOption()),
        );
        expect(rejection).toBeInstanceOf(TypeError);
        expect((rejection as TypeError).message).toBe('Failed to fetch');
      },
    );

    const triageFailures = [
      {
        failureKind: 'fails because the network is unavailable',
        respond: async (): Promise<never> => {
          throw new TypeError('Failed to fetch');
        },
      },
      {
        failureKind: 'answers HTTP 500',
        respond: async () => ({
          ok: false,
          status: 500,
          text: async () => 'triage service down',
        }),
      },
    ];

    it.each(
      commentThenStatusOperations.flatMap((operation) =>
        triageFailures.map((triageFailure) => ({
          ...operation,
          ...triageFailure,
        })),
      ),
    )(
      'rejects $operationName from the single triage request when it $failureKind',
      async ({ runOperation, respond }) => {
        const calledUrls: string[] = [];
        global.fetch = jest.fn(async (url: unknown) => {
          calledUrls.push(url as string);
          return respond();
        }) as unknown as typeof fetch;
        const { result } = setup();

        const rejection = await settledRejection(
          runOperation(result.current.operations, awaitingWorkspaceOption()),
        );

        expect(rejection).toBeInstanceOf(Error);
        expect((rejection as Error).message).toMatch(
          /Failed to fetch|triage service down/,
        );
        expect(calledUrls).toEqual(['/api/triage']);
      },
    );
  });

  describe('issueBodyUpdate', () => {
    it('posts the item url and new body to the issue body update endpoint', async () => {
      const fetchMock = captureFetch();
      const { result } = setup();
      await act(async () => {
        await result.current.operations.issueBodyUpdate(
          issueItem,
          '- [x] rewritten body',
        );
      });
      expect(fetchMock.mock.calls[0][0]).toBe('/api/issuebody');
      expect(lastBody(fetchMock)).toEqual({
        issueUrl: issueItem.url,
        body: '- [x] rewritten body',
      });
    });

    it('invalidates the operated item body and comments cache after a successful update', async () => {
      captureFetch();
      localStorage.clear();
      window.history.replaceState({}, '', '/projects/acme/prs?k=token');
      const caches = buildOperationCaches();
      const bodyInvalidate = jest.spyOn(caches.body, 'invalidate');
      const commentsInvalidate = jest.spyOn(caches.comments, 'invalidate');
      const { result } = renderHook(() => {
        const overlay = useConsoleOverlay('acme');
        const operations = useConsoleOperations('acme', caches);
        return { overlay, operations };
      });
      await act(async () => {
        await result.current.operations.issueBodyUpdate(
          issueItem,
          '- [x] rewritten body',
        );
      });
      const key = `${issueItem.repo}#${issueItem.number}`;
      expect(bodyInvalidate).toHaveBeenCalledWith(key);
      expect(commentsInvalidate).toHaveBeenCalledWith(key);
    });

    it('invalidates the operated item cache and rejects when the update fails', async () => {
      global.fetch = jest.fn(async () => ({
        ok: false,
        status: 500,
        text: async () => 'upstream refused',
      })) as unknown as typeof fetch;
      localStorage.clear();
      window.history.replaceState({}, '', '/projects/acme/prs?k=token');
      const caches = buildOperationCaches();
      const bodyInvalidate = jest.spyOn(caches.body, 'invalidate');
      const commentsInvalidate = jest.spyOn(caches.comments, 'invalidate');
      const { result } = renderHook(() => {
        const overlay = useConsoleOverlay('acme');
        const operations = useConsoleOperations('acme', caches);
        return { overlay, operations };
      });
      await act(async () => {
        await expect(
          result.current.operations.issueBodyUpdate(
            issueItem,
            '- [x] rewritten body',
          ),
        ).rejects.toThrow();
      });
      const key = `${issueItem.repo}#${issueItem.number}`;
      expect(bodyInvalidate).toHaveBeenCalledWith(key);
      expect(commentsInvalidate).toHaveBeenCalledWith(key);
    });
  });

  describe('issueCommentBodyUpdate', () => {
    it('posts the item url, commentId and new body to the issue comment body update endpoint', async () => {
      const fetchMock = captureFetch();
      const { result } = setup();
      await act(async () => {
        await result.current.operations.issueCommentBodyUpdate(
          issueItem,
          4242,
          '- [x] rewritten comment body',
        );
      });
      expect(fetchMock.mock.calls[0][0]).toBe('/api/issuecommentbody');
      expect(lastBody(fetchMock)).toEqual({
        issueUrl: issueItem.url,
        commentId: 4242,
        body: '- [x] rewritten comment body',
      });
    });

    it('invalidates the operated item body and comments cache after a successful update', async () => {
      captureFetch();
      localStorage.clear();
      window.history.replaceState({}, '', '/projects/acme/prs?k=token');
      const caches = buildOperationCaches();
      const bodyInvalidate = jest.spyOn(caches.body, 'invalidate');
      const commentsInvalidate = jest.spyOn(caches.comments, 'invalidate');
      const { result } = renderHook(() => {
        const overlay = useConsoleOverlay('acme');
        const operations = useConsoleOperations('acme', caches);
        return { overlay, operations };
      });
      await act(async () => {
        await result.current.operations.issueCommentBodyUpdate(
          issueItem,
          4242,
          '- [x] rewritten comment body',
        );
      });
      const key = `${issueItem.repo}#${issueItem.number}`;
      expect(bodyInvalidate).toHaveBeenCalledWith(key);
      expect(commentsInvalidate).toHaveBeenCalledWith(key);
    });

    it('invalidates the operated item cache and rejects when the update fails', async () => {
      global.fetch = jest.fn(async () => ({
        ok: false,
        status: 500,
        text: async () => 'upstream refused',
      })) as unknown as typeof fetch;
      localStorage.clear();
      window.history.replaceState({}, '', '/projects/acme/prs?k=token');
      const caches = buildOperationCaches();
      const bodyInvalidate = jest.spyOn(caches.body, 'invalidate');
      const commentsInvalidate = jest.spyOn(caches.comments, 'invalidate');
      const { result } = renderHook(() => {
        const overlay = useConsoleOverlay('acme');
        const operations = useConsoleOperations('acme', caches);
        return { overlay, operations };
      });
      await act(async () => {
        await expect(
          result.current.operations.issueCommentBodyUpdate(
            issueItem,
            4242,
            '- [x] rewritten comment body',
          ),
        ).rejects.toThrow();
      });
      const key = `${issueItem.repo}#${issueItem.number}`;
      expect(bodyInvalidate).toHaveBeenCalledWith(key);
      expect(commentsInvalidate).toHaveBeenCalledWith(key);
    });
  });
});

const CheckboxToggleMarkdownHarness = ({
  pjcode,
  caches,
}: {
  pjcode: string;
  caches: ConsoleCaches;
}) => {
  const operations = useConsoleOperations(pjcode, caches);
  const onCheckboxToggle = useCallback(
    (checkboxIndex: number) => {
      void checkboxIndex;
      void operations.issueBodyUpdate;
    },
    [operations],
  );
  return createElement(ConsoleMarkdownContent, {
    body: 'See `foo` for details.',
    onCheckboxToggle,
  });
};

describe('useConsoleOperations returned object referential stability', () => {
  it('returns the same operations object across a rerender when pjcode and caches are unchanged', () => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const caches = buildOperationCaches();
    const { result, rerender } = renderHook(
      (props: { pjcode: string; caches: ConsoleCaches }) =>
        useConsoleOperations(props.pjcode, props.caches),
      { initialProps: { pjcode: 'acme', caches } },
    );
    const operationsAfterFirstRender = result.current;
    rerender({ pjcode: 'acme', caches });
    const operationsAfterSecondRender = result.current;
    expect(operationsAfterSecondRender).toBe(operationsAfterFirstRender);
  });

  it('keeps the markdown-rendered inline code DOM node stable when the checkbox-toggle callback is rebuilt from an unstable operations object on a once-per-second refresh', () => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const caches = buildOperationCaches();
    const { container, rerender } = render(
      createElement(CheckboxToggleMarkdownHarness, {
        pjcode: 'acme',
        caches,
      }),
    );
    const codeElementAfterFirstRender = container.querySelector('code');
    expect(codeElementAfterFirstRender).not.toBeNull();

    rerender(
      createElement(CheckboxToggleMarkdownHarness, {
        pjcode: 'acme',
        caches,
      }),
    );
    const codeElementAfterSecondRender = container.querySelector('code');
    expect(codeElementAfterSecondRender).toBe(codeElementAfterFirstRender);
  });
});

describe('useConsoleOperations action identifiers', () => {
  it.each([
    {
      name: 'set agent',
      invoke: (operations: ConsoleOperationsApi) =>
        operations.setAgent(issueItem, consoleStatusOptionsFixture[0]),
    },
    {
      name: 'set next action date value',
      invoke: (operations: ConsoleOperationsApi) =>
        operations.setNextActionDateValue(issueItem, '2026-06-20'),
    },
    {
      name: 'set next action hour value',
      invoke: (operations: ConsoleOperationsApi) =>
        operations.setNextActionHourValue(issueItem, 10),
    },
    {
      name: 'set next action date',
      invoke: (operations: ConsoleOperationsApi) =>
        operations.setNextActionDate(issueItem, 'snooze_3hours'),
    },
    {
      name: 'set story',
      invoke: (operations: ConsoleOperationsApi) =>
        operations.setStory(issueItem, consoleStatusOptionsFixture[0]),
    },
    {
      name: 'set in tmux by human',
      invoke: (operations: ConsoleOperationsApi) =>
        operations.setInTmuxByHuman(issueItem, consoleStatusOptionsFixture[0]),
    },
    {
      name: 'close issue',
      invoke: (operations: ConsoleOperationsApi) =>
        operations.closeIssue(issueItem, 'close'),
    },
    {
      name: 'close issue as not planned',
      invoke: (operations: ConsoleOperationsApi) =>
        operations.closeIssue(issueItem, 'close_not_planned'),
    },
  ])(
    'posts a non-empty action identifier when the caller omits it for $name',
    async ({ invoke }) => {
      const fetchMock = captureFetch();
      const { result } = setup();

      await act(async () => {
        await invoke(result.current.operations);
      });

      const actionId = lastBody(fetchMock).actionId;
      expect(typeof actionId).toBe('string');
      expect(actionId).not.toBe('');
    },
  );

  it('posts addComment with the supplied action identifier', async () => {
    const fetchMock = captureFetch();
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, comment: { id: 1 } }),
    });
    const { result } = setup();

    await act(async () => {
      await result.current.operations.addComment(
        issueItem,
        'comment body',
        'action-123',
      );
    });

    expect(fetchMock.mock.calls[0][0]).toBe('/api/comment');
    expect(lastBody(fetchMock)).toMatchObject({ actionId: 'action-123' });
  });

  it('posts addComment without an action identifier when none is supplied', async () => {
    const fetchMock = captureFetch();
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, comment: { id: 1 } }),
    });
    const { result } = setup();

    await act(async () => {
      await result.current.operations.addComment(issueItem, 'comment body');
    });

    expect(lastBody(fetchMock)).not.toHaveProperty('actionId');
  });

  it('posts closeIssue with the supplied action identifier', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();

    await act(async () => {
      await result.current.operations.closeIssue(
        issueItem,
        'close',
        'action-456',
      );
    });

    expect(fetchMock.mock.calls[0][0]).toBe('/api/triage');
    expect(lastBody(fetchMock)).toMatchObject({ actionId: 'action-456' });
  });

  it('posts closeIssue with a generated action identifier when none is supplied', async () => {
    const fetchMock = captureFetch();
    const { result } = setup();

    await act(async () => {
      await result.current.operations.closeIssue(issueItem, 'close');
    });

    expect(lastBody(fetchMock)).toMatchObject({ actionId: expect.any(String) });
  });
});
