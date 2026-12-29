import type {
  ConsoleV2UpstreamFetch,
  ConsoleV2UpstreamResponse,
} from './consoleV2GitHubUpstream';

export type FakeUpstreamHop = {
  status: number;
  headers?: Record<string, string>;
  body?: Uint8Array;
};

export type FakeUpstreamCall = {
  url: string;
  headers: Readonly<Record<string, string>>;
};

export const streamOf = (bytes: Uint8Array): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });

export const fakeUpstreamFetch = (
  hops: Readonly<Record<string, FakeUpstreamHop>>,
  calls: FakeUpstreamCall[],
): ConsoleV2UpstreamFetch => {
  return async (url, headers): Promise<ConsoleV2UpstreamResponse> => {
    calls.push({ url: url.href, headers });
    const hop = hops[url.href];
    if (hop === undefined) throw new Error(`no fake hop for ${url.href}`);
    return {
      status: hop.status,
      headers: hop.headers ?? {},
      body: hop.body === undefined ? null : streamOf(hop.body),
    };
  };
};
