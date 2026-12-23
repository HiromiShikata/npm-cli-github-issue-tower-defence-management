type CacheEntry = { etag: string; body: string; status: number };
type ResponseData = { body: string; status: number; headers: Headers };
const entries = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<ResponseData>>();
const MAX_ENTRIES = 5000;
const responseFromData = (data: ResponseData): Response =>
  new Response(data.body, { status: data.status, headers: data.headers });

export const fetchConditionallyCachedIssueRead = async (
  url: string,
  request: (headers: Record<string, string>) => Promise<Response>,
): Promise<Response> => {
  const pending = inFlight.get(url);
  if (pending !== undefined) return responseFromData(await pending);
  const previous = entries.get(url);
  const promise = (async (): Promise<ResponseData> => {
    const response = await request(
      previous === undefined ? {} : { 'If-None-Match': previous.etag },
    );
    if (response.status === 304 && previous !== undefined)
      return {
        body: previous.body,
        status: previous.status,
        headers: new Headers({
          etag: previous.etag,
          'content-type': 'application/json',
        }),
      };
    const body = await response.text();
    if (!response.ok)
      return { body, status: response.status, headers: response.headers };
    const etag = response.headers.get('etag');
    if (etag !== null) {
      entries.delete(url);
      entries.set(url, { etag, body, status: response.status });
      while (entries.size > MAX_ENTRIES) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
    }
    return { body, status: response.status, headers: response.headers };
  })();
  inFlight.set(url, promise);
  try {
    return responseFromData(await promise);
  } finally {
    inFlight.delete(url);
  }
};
