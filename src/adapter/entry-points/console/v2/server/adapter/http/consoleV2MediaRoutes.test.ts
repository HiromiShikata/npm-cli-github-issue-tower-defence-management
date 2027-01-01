import { createConsoleV2HttpHandler } from './consoleV2HttpHandler';
import type {
  ConsoleV2HttpRequest,
  ConsoleV2HttpResponse,
} from './consoleV2HttpRequest';

const neverRead = async (): Promise<never> => {
  throw new Error('not used by the media routes');
};

const handlerWith = (
  resolveRepositoryToken?: (owner: string) => string | null,
) =>
  createConsoleV2HttpHandler({
    accessToken: 'secret',
    readChangesAfter: neverRead,
    readFullSnapshot: neverRead,
    streamPollIntervalMilliseconds: 1000,
    waitMilliseconds: neverRead,
    logError: () => undefined,
    resolveRepositoryToken,
  });

const imageRequest = (
  headers: Record<string, string | undefined>,
  method = 'GET',
): ConsoleV2HttpRequest => ({
  method,
  url: new URL(
    'https://console.example/v2/api/img?url=https%3A%2F%2Fgithub.com%2Fuser-attachments%2Fassets%2Fa1&itemUrl=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fissues%2F1',
  ),
  headers,
});

describe('consoleV2 media routes', () => {
  it('refuses a request without the access token, as the other V2 API routes do', async () => {
    const response: ConsoleV2HttpResponse = await handlerWith(() => 'token')(
      imageRequest({}),
    );
    expect(response).toEqual({
      kind: 'json',
      statusCode: 401,
      body: 'Unauthorized',
    });
  });

  it('serves the image route to a request that presents the access token in the cookie', async () => {
    const response = await handlerWith(() => null)(
      imageRequest({ cookie: 'pv_token=secret' }),
    );
    expect(response).toEqual({
      kind: 'json',
      statusCode: 502,
      body: { error: 'github token is not configured' },
    });
  });

  it('answers 405 to a write method on a media route', async () => {
    const response = await handlerWith(() => 'token')(
      imageRequest({ cookie: 'pv_token=secret' }, 'POST'),
    );
    expect(response).toEqual({
      kind: 'json',
      statusCode: 405,
      body: { error: 'methodNotAllowed' },
    });
  });
});
