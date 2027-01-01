import { fetchProjectReadmeConfig } from '../lib/consoleApi';
import {
  prefetchConsoleProjectSettings,
  saveConsoleProjectSettings,
} from './consoleProjectSettings';

jest.mock('../lib/consoleApi', () => ({
  fetchProjectReadmeConfig: jest.fn(),
}));

const fetchMock = jest.mocked(fetchProjectReadmeConfig);

describe('prefetchConsoleProjectSettings acceptance', () => {
  beforeEach(() => {
    localStorage.clear();
    fetchMock.mockReset();
  });

  it('stores values fetched when the console opens before the settings screen is opened', async () => {
    fetchMock
      .mockResolvedValueOnce({ maximumPreparingIssuesCount: 4 })
      .mockResolvedValueOnce({ maximumPreparingIssuesCount: 12 });

    await prefetchConsoleProjectSettings(['acme', 'beta']);

    expect(
      JSON.parse(localStorage.getItem('console-project-settings') ?? '{}'),
    ).toEqual({
      acme: 4,
      beta: 12,
    });
  });

  it('does not let an in-flight prefetch overwrite a value saved while it runs', async () => {
    let resolveServerValue: (value: {
      maximumPreparingIssuesCount: number;
    }) => void = () => undefined;
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveServerValue = resolve;
        }),
    );

    const prefetch = prefetchConsoleProjectSettings(['acme']);
    saveConsoleProjectSettings({ acme: '8' });
    resolveServerValue({ maximumPreparingIssuesCount: 3 });
    await prefetch;

    expect(
      JSON.parse(localStorage.getItem('console-project-settings') ?? '{}'),
    ).toEqual({ acme: 8 });
  });
});
