import 'fake-indexeddb/auto';
import '@testing-library/jest-dom';
import { configure } from '@testing-library/react';

configure({ asyncUtilTimeout: 5000 });
import {
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from './src/features/console/hooks/consoleActionDelivery';
import { durableSubmitQueueStore } from './src/features/console/lib/durableSubmitQueueStore';

const consoleTabs = [
  'workflow-blocker',
  'prs',
  'triage',
  'unread',
  'failed-preparation',
  'todo-by-human',
  'queued',
  'stories',
];

const installSyncPayloadAdapter = (): void => {
  let fetchImplementation = globalThis.fetch;
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    get: () => fetchImplementation,
    set: (next: typeof fetch) => {
      const original = next;
      const adaptedFetch = (async (...args: Parameters<typeof fetch>) => {
        const [input, init] = args;
        const path = new URL(String(input), window.location.origin).pathname;
        const match = path.match(/^\/projects\/([^/]+)\/sync\.json$/);
        if (match === null) return original(...args);
        const pjcode = match[1];
        const sinceParameter = new URL(
          String(input),
          window.location.origin,
        ).searchParams.get('since');
        const sinceRevision =
          sinceParameter === null ? null : Number(sinceParameter);
        const payloadRevision = sinceRevision === null ? 1 : sinceRevision + 1;
        const served = await Promise.resolve(original(...args)).catch(
          () => null,
        );
        if (served !== null && served.ok === true) {
          const servedJson: unknown = await served.json().catch(() => null);
          if (
            typeof servedJson === 'object' &&
            servedJson !== null &&
            (servedJson as { schemaVersion?: unknown }).schemaVersion === 1
          )
            return {
              ok: true,
              status: 200,
              json: async () => servedJson,
            } as Response;
        }
        const lists: Record<string, unknown> = {};
        const responses = await Promise.all(
          consoleTabs.map(async (tab) => ({
            tab,
            response: await original(
              `/projects/${pjcode}/${tab}/list.json`,
              init,
            ),
          })),
        );
        for (const { tab, response } of responses) {
          if (!response.ok) return response;
          lists[tab] = await response.json();
        }
        const readDetailJson = async (
          apiPath: string,
          itemUrl: string,
        ): Promise<Record<string, unknown> | null> => {
          try {
            const response = await original(
              `${apiPath}?url=${encodeURIComponent(itemUrl)}`,
              init,
            );
            if (!response.ok) return null;
            const json: unknown = await response.json();
            return typeof json === 'object' && json !== null
              ? (json as Record<string, unknown>)
              : null;
          } catch {
            return null;
          }
        };
        const itemRecords = Object.values(lists).flatMap((list) => {
          if (
            typeof list !== 'object' ||
            list === null ||
            !Array.isArray((list as { items?: unknown }).items)
          )
            return [];
          return (list as { items: unknown[] }).items.flatMap((item) =>
            typeof item === 'object' && item !== null
              ? [item as Record<string, unknown>]
              : [],
          );
        });
        const details = (
          await Promise.all(
            itemRecords.map(async (record) => {
              if (
                typeof record.projectItemId !== 'string' ||
                typeof record.url !== 'string'
              )
                return [];
              const bodyJson = await readDetailJson(
                '/api/itembody',
                record.url,
              );
              const commentsJson = await readDetailJson(
                '/api/comments',
                record.url,
              );
              const comments = Array.isArray(commentsJson?.comments)
                ? (commentsJson.comments as Record<string, unknown>[]).map(
                    (comment, index) => ({
                      id:
                        typeof comment.id === 'number' ? comment.id : index + 1,
                      authorLogin: String(comment.author ?? ''),
                      body: String(comment.body ?? ''),
                      createdAt: String(comment.createdAt ?? ''),
                      updatedAt: String(
                        comment.updatedAt ?? comment.createdAt ?? '',
                      ),
                    }),
                  )
                : [];
              return [
                {
                  revision: payloadRevision,
                  projectItemId: record.projectItemId,
                  url: record.url,
                  isPr: record.isPr === true,
                  body:
                    typeof bodyJson?.body === 'string'
                      ? bodyJson.body
                      : '# body',
                  commentCount: comments.length,
                  lastCommentId:
                    comments.length > 0
                      ? comments[comments.length - 1].id
                      : null,
                  lastCommentUpdatedAt:
                    comments.length > 0
                      ? comments[comments.length - 1].updatedAt
                      : null,
                  comments,
                  commentsComplete: true,
                  relatedOpenPullRequestUrls: Array.isArray(
                    record.relatedOpenPullRequestUrls,
                  )
                    ? record.relatedOpenPullRequestUrls
                    : [],
                },
              ];
            }),
          )
        ).flat();
        const generatedAtValues = Object.values(lists).flatMap((list) =>
          typeof (list as { generatedAt?: unknown }).generatedAt === 'string'
            ? [(list as { generatedAt: string }).generatedAt]
            : [],
        );
        const newestGeneratedAt =
          generatedAtValues.length > 0
            ? generatedAtValues.reduce((newest, value) =>
                Date.parse(value) > Date.parse(newest) ? value : newest,
              )
            : new Date().toISOString();
        return {
          ok: true,
          status: 200,
          json: async () => ({
            schemaVersion: 1,
            pjcode,
            syncedAt: newestGeneratedAt,
            revision: payloadRevision,
            sinceRevision,
            detailProjectItemIds: details.map((detail) => detail.projectItemId),
            lists,
            details,
            completeness: {
              itemCount: details.length,
              commentsCompleteCount: details.length,
            },
          }),
        } as Response;
      }) as typeof fetch;
      if (jest.isMockFunction(original)) {
        Object.defineProperty(adaptedFetch, 'mock', {
          configurable: true,
          get: () => (original as jest.Mock).mock,
        });
      }
      fetchImplementation = adaptedFetch;
    },
  });
};

installSyncPayloadAdapter();

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

beforeEach(async () => {
  await whenPersistedWritesSettled();
  const stored = await durableSubmitQueueStore.listActions();
  await Promise.all(
    stored.map((action) => durableSubmitQueueStore.removeAction(action.id)),
  );
  setPersistedConsoleActionsForStory([]);
});
