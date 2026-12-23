type CacheEntry = { etag: string; body: string };
const entries = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<Response>>();
const MAX_ENTRIES = 5000;

export const fetchConditionallyCachedIssueRead = async (
  url: string,
  request: (headers: Record<string, string>) => Promise<Response>,
): Promise<Response> => {
  const pending = inFlight.get(url);
  if (pending !== undefined) return (await pending).clone();
  const previous = entries.get(url);
  const promise = (async () => {
    const response = await request(
      previous === undefined ? {} : { 'If-None-Match': previous.etag },
    );
    if (response.status === 304 && previous !== undefined) {
      return new Response(previous.body, {
        status: 200,
        headers: { etag: previous.etag, 'content-type': 'application/json' },
      });
    }
    if (response.ok) {
      const etag = response.headers.get('etag');
      if (etag !== null) {
        const body = await response.clone().text();
        entries.delete(url);
        entries.set(url, { etag, body });
        while (entries.size > MAX_ENTRIES) {
          const oldest = entries.keys().next().value;
          if (oldest !== undefined) entries.delete(oldest);
        }
      }
    }
    return response;
  })();
  inFlight.set(url, promise);
  try {
    return (await promise).clone();
  } finally {
    inFlight.delete(url);
  }
};
