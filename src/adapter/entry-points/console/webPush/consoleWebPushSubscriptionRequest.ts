import type * as http from 'node:http';
import { finished, type Readable } from 'node:stream';
import type { ConsoleWebPushSubscriptionStore } from './consoleWebPushSubscriptionStore';
import {
  readConsoleWebPushFingerprints,
  type ConsoleWebPushFingerprints,
} from './consoleWebPushFingerprint';
import {
  isClientDisconnect,
  logClientDisconnect,
} from '../../../http/clientDisconnect';

const sentFingerprintsOf = (fingerprints: ConsoleWebPushFingerprints) => ({
  lastSentOwnerActedFingerprint: fingerprints.ownerActed,
  lastSentOtherFingerprint: fingerprints.other,
});

const maximumSubscriptionBodyBytes = 16_384;
const maximumP256dhCharacters = 128;
const maximumAuthCharacters = 64;
const maximumSubscriptionCount = 100;

export class ConsoleWebPushRequestBodyTooLargeError extends Error {
  constructor() {
    super('request body too large');
    this.name = 'ConsoleWebPushRequestBodyTooLargeError';
  }
}

export const readConsoleWebPushSubscriptionBody = (
  request: Readable,
): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let receivedBytes = 0;
    const onData = (chunk: Buffer): void => {
      receivedBytes += chunk.length;
      if (receivedBytes > maximumSubscriptionBodyBytes) {
        request.off('data', onData);
        request.off('end', onEnd);
        request.pause();
        reject(new ConsoleWebPushRequestBodyTooLargeError());
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = (): void => {
      request.off('data', onData);
      request.off('end', onEnd);
      resolve(Buffer.concat(chunks).toString('utf-8'));
    };
    request.on('data', onData);
    request.on('end', onEnd);
    finished(request, (error) => {
      if (error != null) {
        reject(error);
      }
    });
  });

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
const hasBoundedKeyLengths = (values: {
  p256dh: string;
  auth: string;
}): boolean =>
  values.p256dh.length <= maximumP256dhCharacters &&
  values.auth.length <= maximumAuthCharacters;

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
    const rawBody = await input.readBody(input.request);
    if (Buffer.byteLength(rawBody, 'utf-8') > maximumSubscriptionBodyBytes) {
      input.sendJson(input.response, 413, { error: 'request body too large' });
      return;
    }
    parsed = JSON.parse(rawBody);
  } catch (error) {
    if (error instanceof ConsoleWebPushRequestBodyTooLargeError) {
      input.sendJson(input.response, 413, { error: 'request body too large' });
      return;
    }
    if (isClientDisconnect(error, input.request)) {
      logClientDisconnect(error, input.request.url);
      return;
    }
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
  if (
    !hasBoundedKeyLengths({
      p256dh: parsed.keys.p256dh,
      auth: parsed.keys.auth,
    })
  ) {
    input.sendJson(input.response, 400, {
      error: 'invalid web push subscription',
    });
    return;
  }
  const subscriptions = await input.store.list();
  const existing = subscriptions.find(
    (record) => record.endpoint === parsed.endpoint,
  );
  if (existing === undefined) {
    if (subscriptions.length >= maximumSubscriptionCount) {
      input.sendJson(input.response, 429, {
        error: 'subscription limit reached',
      });
      return;
    }
    await input.store.save({
      endpoint: parsed.endpoint,
      keys: { p256dh: parsed.keys.p256dh, auth: parsed.keys.auth },
      ...sentFingerprintsOf(
        readConsoleWebPushFingerprints({
          reader: { readLists: input.readLists },
          dataDirectory: input.dataDirectory,
          projectCodes: input.projectCodes,
        }),
      ),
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
