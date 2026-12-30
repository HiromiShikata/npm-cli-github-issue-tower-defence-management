import {
  fetchProjectReadmeConfig,
  postProjectMaxPreparingUpdate,
} from './consoleApi';

const installFetch = (responses: unknown[]): jest.Mock => {
  const fetchMock = jest.fn().mockImplementation(async () => {
    const body = responses.shift();
    return {
      ok: true,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  });
  Object.defineProperty(globalThis, 'fetch', {
    value: fetchMock,
    configurable: true,
    writable: true,
  });
  return fetchMock;
};

describe('project settings seen counts', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('adds the remembered count for the matching project code', async () => {
    const fetchMock = installFetch([
      { maximumPreparingIssuesCount: 5 },
      { maximumPreparingIssuesCount: 8 },
      {},
      {},
    ]);

    await fetchProjectReadmeConfig('project-a');
    await fetchProjectReadmeConfig('project-b');
    await postProjectMaxPreparingUpdate({
      pjcode: 'project-a',
      maximumPreparingIssuesCount: 9,
    });
    await postProjectMaxPreparingUpdate({
      pjcode: 'project-b',
      maximumPreparingIssuesCount: 10,
    });

    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({
      pjcode: 'project-a',
      maximumPreparingIssuesCount: 9,
      seenMaximumPreparingIssuesCount: 5,
    });
    expect(JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body))).toEqual({
      pjcode: 'project-b',
      maximumPreparingIssuesCount: 10,
      seenMaximumPreparingIssuesCount: 8,
    });
  });

  it('omits the seen count when the project has not been read', async () => {
    const fetchMock = installFetch([{}]);

    await postProjectMaxPreparingUpdate({
      pjcode: 'unread-project',
      maximumPreparingIssuesCount: 9,
    });

    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      pjcode: 'unread-project',
      maximumPreparingIssuesCount: 9,
    });
  });
});
