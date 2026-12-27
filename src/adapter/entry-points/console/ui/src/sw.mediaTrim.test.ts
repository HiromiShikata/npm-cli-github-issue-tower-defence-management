import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as { MessagePort?: unknown }).MessagePort = MessagePort;
(globalThis as { MessageChannel?: unknown }).MessageChannel = MessageChannel;
const { Response: UndiciResponse } =
  require('undici') as typeof import('undici');

type Cache = {
  entries: Map<string, Response>;
  keys: jest.Mock;
  match: jest.Mock;
  put: jest.Mock;
  delete: jest.Mock;
};

const source = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');
const itemUrl = 'https://github.com/example/repository/issues/42';
const media = (index: number) =>
  `https://github.com/user-attachments/assets/video-${index}`;
const request = (index: number) =>
  `http://localhost/api/media?url=${encodeURIComponent(media(index))}&itemUrl=${encodeURIComponent(itemUrl)}`;
const key = (index: number) =>
  `http://localhost/api/media?url=${encodeURIComponent(media(index))}&repo=example%2Frepository`;

const createHarness = () => {
  const entries = new Map<string, Response>();
  const cache: Cache = {
    entries,
    keys: jest.fn(async () => [...entries.keys()].map((url) => ({ url }))),
    match: jest.fn(async (value: string | { url: string }) =>
      entries.get(typeof value === 'string' ? value : value.url),
    ),
    put: jest.fn(
      async (value: string | { url: string }, response: Response) => {
        entries.set(typeof value === 'string' ? value : value.url, response);
      },
    ),
    delete: jest.fn(async (value: string | { url: string }) =>
      entries.delete(typeof value === 'string' ? value : value.url),
    ),
  };
  const listeners: Record<string, (event: unknown) => void> = {};
  const self = {
    location: { origin: 'http://localhost' },
    clients: { matchAll: jest.fn(async () => []), claim: jest.fn() },
    addEventListener: (name: string, listener: (event: unknown) => void) => {
      listeners[name] = listener;
    },
  };
  const context = vm.createContext({
    self,
    caches: { open: jest.fn(async () => cache) },
    fetch: jest.fn(
      async () =>
        new UndiciResponse('network', {
          headers: { 'content-type': 'video/mp4' },
        }),
    ),
    URL,
    Response: UndiciResponse,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
  });
  vm.runInContext(source, context);
  return { cache, listeners };
};

describe('service worker media cache trimming', () => {
  it('stored media entries remain cached when trimming exceeds the limit', async () => {
    const harness = createHarness();
    harness.cache.entries.set(
      key(0),
      new UndiciResponse('pinned', {
        headers: { 'content-type': 'video/mp4' },
      }) as unknown as Response,
    );
    const pinWaits: Promise<unknown>[] = [];
    harness.listeners.message({
      data: {
        type: 'console-image-protect',
        imageProxyUrls: [
          `/api/media?url=${encodeURIComponent(media(0))}&itemUrl=${encodeURIComponent(itemUrl)}`,
        ],
      },
      source: undefined,
      waitUntil: (promise: Promise<unknown>) => pinWaits.push(promise),
    });
    await Promise.all(pinWaits);
    for (let index = 0; index < 301; index += 1)
      harness.cache.entries.set(
        key(index + 1),
        new UndiciResponse('video', {
          headers: { 'content-type': 'video/mp4' },
        }) as unknown as Response,
      );
    const event = {
      request: {
        method: 'GET',
        mode: 'cors',
        url: request(302),
        headers: { get: () => null },
      },
      respondWith: jest.fn(),
      waitUntil: jest.fn(),
    };
    harness.listeners.fetch(event);
    await event.respondWith.mock.calls[0][0];
    await Promise.all(event.waitUntil.mock.calls.map(([promise]) => promise));
    expect(harness.cache.entries.has(key(0))).toBe(true);
  });
});
