import { GoogleChatSpaceApi } from './GoogleChatSpaceApi';

type LookupErrorInput = {
  response?: { status: number };
  code?: string;
  message: string;
};

const rejectingClient = (error: LookupErrorInput) => ({
  spaces: { get: jest.fn().mockRejectedValue(error) },
});

describe('GoogleChatSpaceApi lookup status classification', () => {
  it.each([
    { status: 400, retryable: false },
    { status: 401, retryable: true },
    { status: 403, retryable: true },
    { status: 404, retryable: false },
    { status: 408, retryable: true },
    { status: 429, retryable: true },
    { status: 500, retryable: true },
    { status: 502, retryable: true },
    { status: 503, retryable: true },
  ])(
    'classifies HTTP $status as retryable=$retryable',
    async ({ status, retryable }) => {
      const api = new GoogleChatSpaceApi(
        rejectingClient({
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
    const api = new GoogleChatSpaceApi(rejectingClient({ code, message }), {});

    await expect(
      api.isDirectMessageSpace('spaces/placeholder'),
    ).rejects.toMatchObject({
      retryable: true,
    });
  });

  it('classifies a no-status non-network error as permanent', async () => {
    const api = new GoogleChatSpaceApi(
      rejectingClient({ message: 'missing service-account key file' }),
      {},
    );

    await expect(
      api.isDirectMessageSpace('spaces/placeholder'),
    ).rejects.toMatchObject({ retryable: false, status: null });
  });
});
