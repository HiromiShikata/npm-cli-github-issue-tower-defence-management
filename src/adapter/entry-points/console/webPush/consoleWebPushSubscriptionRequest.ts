import type * as http from 'node:http';
import type { ConsoleWebPushSubscriptionStore } from './consoleWebPushSubscriptionStore';
import { readConsoleWebPushCurrentRevision } from './consoleWebPushRevision';

const allowedPushServiceHostnames = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
]);

const isAllowedPushServiceEndpoint = (endpoint: string): boolean => {
  try {
    const url = new URL(endpoint);
    return (
      url.protocol === 'https:' &&
      (allowedPushServiceHostnames.has(url.hostname) ||
        url.hostname.endsWith('.notify.windows.com'))
    );
  } catch {
    return false;
  }
};
export const handleConsoleWebPushSubscriptionRequest = async (input: {
  request: http.IncomingMessage;
  response: http.ServerResponse;
  readBody: (request: http.IncomingMessage) => Promise<string>;
  sendJson: (
    response: http.ServerResponse,
    status: number,
    body: unknown,
  ) => void;
  store: ConsoleWebPushSubscriptionStore;
  dataDirectory: string;
  projectCodes: readonly string[];
  readLists: (
    dataDirectory: string,
    projectCode: string,
    since: number | null,
  ) => { kind: string; body?: unknown };
}): Promise<void> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await input.readBody(input.request));
  } catch {
    input.sendJson(input.response, 400, { error: 'invalid JSON body' });
    return;
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('endpoint' in parsed) ||
    !('keys' in parsed) ||
    typeof parsed.endpoint !== 'string' ||
    !isAllowedPushServiceEndpoint(parsed.endpoint) ||
    typeof parsed.keys !== 'object' ||
    parsed.keys === null ||
    !('p256dh' in parsed.keys) ||
    !('auth' in parsed.keys) ||
    typeof parsed.keys.p256dh !== 'string' ||
    typeof parsed.keys.auth !== 'string'
  ) {
    input.sendJson(input.response, 400, {
      error: 'invalid web push subscription',
    });
    return;
  }
  const existing = (await input.store.list()).find(
    (record) => record.endpoint === parsed.endpoint,
  );
  if (existing === undefined) {
    await input.store.save({
      endpoint: parsed.endpoint,
      keys: { p256dh: parsed.keys.p256dh, auth: parsed.keys.auth },
      lastSentRevision: readConsoleWebPushCurrentRevision({
        reader: { readLists: input.readLists },
        dataDirectory: input.dataDirectory,
        projectCodes: input.projectCodes,
      }),
      lastSentAt: null,
    });
  } else {
    await input.store.save({
      ...existing,
      keys: { p256dh: parsed.keys.p256dh, auth: parsed.keys.auth },
    });
  }
  input.sendJson(input.response, 200, { ok: true });
};
