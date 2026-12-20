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

  it.each([401, 403])(
    'classifies authorization HTTP %s failures as permanent lookup errors',
    async (status) => {
      const api = new GoogleChatSpaceApi(
        rejectingClient({
          response: { status },
          message: `HTTP ${status}`,
        }),
        {},
      );

      await expect(
        api.isDirectMessageSpace('spaces/placeholder'),
      ).rejects.toMatchObject({ retryable: false, status });
    },
  );

  it.each([
    { code: 'ECONNRESET', message: 'connection reset' },
    { code: 'ESOCKETTIMEDOUT', message: 'socket request timed out' },
    { code: 'UNRECOGNISED_ERROR', message: 'unrecognised transport error' },
  ])('classifies $code as retryable', async ({ code, message }) => {
    const api = new GoogleChatSpaceApi(rejectingClient({ code, message }), {});

    await expect(
      api.isDirectMessageSpace('spaces/placeholder'),
    ).rejects.toMatchObject({
      retryable: true,
    });
  });

  it('classifies a no-status error without a code as retryable', async () => {
    const api = new GoogleChatSpaceApi(
      rejectingClient({ message: 'missing service-account key file' }),
      {},
    );

    await expect(
      api.isDirectMessageSpace('spaces/placeholder'),
    ).rejects.toMatchObject({ retryable: true, status: null });
  });
});
