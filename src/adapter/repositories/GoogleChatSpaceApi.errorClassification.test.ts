import { GoogleChatSpaceApi } from './GoogleChatSpaceApi';

type RejectedLookup = {
  response?: { status: number };
  code?: string;
  name?: string;
  message: string;
};

const clientRejecting = (error: RejectedLookup) => ({
  spaces: { get: jest.fn().mockRejectedValue(error) },
});

describe('GoogleChatSpaceApi lookup error classification', () => {
  it.each([
    { status: 400, retryable: false },
    { status: 401, retryable: true },
    { status: 403, retryable: true },
    { status: 404, retryable: false },
    { status: 429, retryable: true },
    { status: 500, retryable: true },
    { status: 503, retryable: true },
  ])(
    'classifies HTTP $status as retryable=$retryable',
    async ({ status, retryable }) => {
      const api = new GoogleChatSpaceApi(
        clientRejecting({
          response: { status },
          message: `HTTP ${status}`,
        }),
        {},
      );

      await expect(
        api.isDirectMessageSpace('spaces/placeholder'),
      ).rejects.toMatchObject({
        retryable,
        status,
      });
    },
  );

  it.each([
    { code: 'ECONNRESET', message: 'connection reset' },
    { code: 'ETIMEDOUT', message: 'request timed out' },
    { code: 'ENOTFOUND', message: 'host not found' },
    { code: 'EAI_AGAIN', message: 'temporary DNS failure' },
    { code: 'ECONNREFUSED', message: 'connection refused' },
    { code: 'EPIPE', message: 'broken pipe' },
  ])('classifies $code as retryable', async ({ code, message }) => {
    const api = new GoogleChatSpaceApi(clientRejecting({ code, message }), {});

    await expect(
      api.isDirectMessageSpace('spaces/placeholder'),
    ).rejects.toMatchObject({
      retryable: true,
    });
  });

  it('classifies AbortError without an HTTP status as retryable', async () => {
    const api = new GoogleChatSpaceApi(
      clientRejecting({ name: 'AbortError', message: 'request aborted' }),
      {},
    );

    await expect(
      api.isDirectMessageSpace('spaces/placeholder'),
    ).rejects.toMatchObject({ retryable: true, status: null });
  });

  it.each([
    { message: 'missing service-account key file' },
    { message: 'malformed credentials' },
    { message: 'invalid argument' },
  ])(
    'classifies a no-status non-network error as permanent: $message',
    async ({ message }) => {
      const api = new GoogleChatSpaceApi(clientRejecting({ message }), {});

      await expect(
        api.isDirectMessageSpace('spaces/placeholder'),
      ).rejects.toMatchObject({ retryable: false, status: null });
    },
  );
});
