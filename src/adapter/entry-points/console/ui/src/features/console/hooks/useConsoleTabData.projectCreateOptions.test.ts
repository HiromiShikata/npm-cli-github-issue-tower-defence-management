import { fetchConsoleProjectCreateOptions } from './useConsoleTabData';

const storyEntry = {
  storyName: 'regular / ops',
  storyOptionId: 'opt-ops',
  color: 'BLUE',
  description: '',
  openItemCount: 2,
  storyViewUrl: null,
  items: [],
};

const agentOption = { id: 'agent-dev', name: 'developer', color: 'GREEN' };

const installFetch = (response: {
  ok: boolean;
  status: number;
  payload?: unknown;
}): jest.Mock => {
  const fetchMock = jest.fn(async () => ({
    ok: response.ok,
    status: response.status,
    json: async () => response.payload ?? {},
  }));
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
};

describe('fetchConsoleProjectCreateOptions', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/?k=token');
  });

  it('requests the stories list.json of the given project', async () => {
    const fetchMock = installFetch({ ok: true, status: 200, payload: {} });

    await fetchConsoleProjectCreateOptions('beta');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/projects/beta/stories/list.json'),
      expect.anything(),
    );
  });

  it('maps the payload to pjcode, nameWithOwner, story entries and agent options', async () => {
    installFetch({
      ok: true,
      status: 200,
      payload: {
        defaultNameWithOwner: 'owner/beta-repo',
        stories: [storyEntry],
        agentOptions: [agentOption],
      },
    });

    const snapshot = await fetchConsoleProjectCreateOptions('beta');

    expect(snapshot).toEqual({
      pjcode: 'beta',
      nameWithOwner: 'owner/beta-repo',
      storyEntries: [storyEntry],
      agentOptions: [agentOption],
    });
  });

  it('returns null nameWithOwner and empty options when the payload omits them', async () => {
    installFetch({ ok: true, status: 200, payload: {} });

    const snapshot = await fetchConsoleProjectCreateOptions('beta');

    expect(snapshot).toEqual({
      pjcode: 'beta',
      nameWithOwner: null,
      storyEntries: [],
      agentOptions: [],
    });
  });

  it.each([
    [404, 'HTTP 404'],
    [500, 'HTTP 500'],
  ])('rejects with an Error on HTTP %i', async (status, message) => {
    installFetch({ ok: false, status });

    await expect(fetchConsoleProjectCreateOptions('beta')).rejects.toThrow(
      message,
    );
  });

  it('rejects with an Error instance on HTTP error', async () => {
    installFetch({ ok: false, status: 503 });

    await expect(
      fetchConsoleProjectCreateOptions('beta'),
    ).rejects.toBeInstanceOf(Error);
  });
});
