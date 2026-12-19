import { GoogleChatSpaceApi } from './GoogleChatSpaceApi';

const clientReturning = (
  get: jest.Mock = jest.fn().mockResolvedValue({ data: {} }),
) => ({ spaces: { get } });

describe('GoogleChatSpaceApi.isDirectMessageSpace', () => {
  it.each([
    {
      name: 'a DIRECT_MESSAGE space type is a direct message',
      data: { spaceType: 'DIRECT_MESSAGE' },
      expected: true,
    },
    {
      name: 'a SPACE space type is not a direct message',
      data: { spaceType: 'SPACE' },
      expected: false,
    },
    {
      name: 'a GROUP_CHAT space type is not a direct message',
      data: { spaceType: 'GROUP_CHAT' },
      expected: false,
    },
    {
      name: 'an unspecified space type is not a direct message',
      data: { spaceType: 'SPACE_TYPE_UNSPECIFIED' },
      expected: false,
    },
    {
      name: 'a legacy DM type without spaceType is not a direct message',
      data: { type: 'DM' },
      expected: false,
    },
  ])('$name', async ({ data, expected }) => {
    const client = clientReturning(
      jest.fn().mockResolvedValue({ data }),
    );
    const api = new GoogleChatSpaceApi(client, {});
    await expect(api.isDirectMessageSpace('spaces/X')).resolves.toBe(expected);
  });

  it('looks up the space by its name', async () => {
    const client = clientReturning(
      jest.fn().mockResolvedValue({ data: { spaceType: 'DIRECT_MESSAGE' } }),
    );
    const api = new GoogleChatSpaceApi(client, {});
    await api.isDirectMessageSpace('spaces/X');
    expect(client.spaces.get).toHaveBeenCalledWith({ name: 'spaces/X' });
  });

  it('rejects with the space name and the original error message when the lookup fails', async () => {
    const client = clientReturning(
      jest.fn().mockRejectedValue(new Error('permission denied')),
    );
    const api = new GoogleChatSpaceApi(client, {});
    await expect(api.isDirectMessageSpace('spaces/X')).rejects.toThrow(
      /spaces\/X.*permission denied/,
    );
  });

  it('memoizes a successful direct-message result per space name', async () => {
    const client = clientReturning(
      jest.fn().mockResolvedValue({ data: { spaceType: 'DIRECT_MESSAGE' } }),
    );
    const api = new GoogleChatSpaceApi(client, {});
    await expect(api.isDirectMessageSpace('spaces/X')).resolves.toBe(true);
    await expect(api.isDirectMessageSpace('spaces/X')).resolves.toBe(true);
    expect(client.spaces.get).toHaveBeenCalledTimes(1);
  });

  it('does not memoize a failed lookup', async () => {
    const client = clientReturning(
      jest
        .fn()
        .mockRejectedValueOnce(new Error('temporary outage'))
        .mockResolvedValueOnce({ data: { spaceType: 'DIRECT_MESSAGE' } }),
    );
    const api = new GoogleChatSpaceApi(client, {});
    await expect(api.isDirectMessageSpace('spaces/X')).rejects.toThrow(
      'temporary outage',
    );
    await expect(api.isDirectMessageSpace('spaces/X')).resolves.toBe(true);
    expect(client.spaces.get).toHaveBeenCalledTimes(2);
  });
});
