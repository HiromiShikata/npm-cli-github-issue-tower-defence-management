import { act, renderHook, waitFor } from '@testing-library/react';
import { fetchProjectList } from '../lib/consoleApi';
import { useConsoleProjectList } from './useConsoleProjectList';

jest.mock('../lib/consoleApi', () => ({
  ...jest.requireActual('../lib/consoleApi'),
  fetchProjectList: jest.fn(),
}));

jest.mock(
  '../lib/consoleWebPushSubscription',
  () => ({
    enableConsoleWebPush: jest.fn(),
    subscribeConsoleWebPush: jest.fn().mockResolvedValue(undefined),
  }),
  { virtual: true },
);

const fetchProjectListMock = fetchProjectList as jest.MockedFunction<
  typeof fetchProjectList
>;

const webPushModule = jest.requireMock('../lib/consoleWebPushSubscription') as {
  enableConsoleWebPush: jest.Mock;
  subscribeConsoleWebPush: jest.Mock;
};

describe('useConsoleProjectList web push activation', () => {
  beforeEach(() => {
    fetchProjectListMock.mockResolvedValue({
      pjcodes: ['acme'],
      projectUrls: null,
      fleetTaskCreateUrl: null,
      nameWithOwnerByPjcode: null,
      disabledPjcodes: [],
      workflowStoryEntries: null,
      workflowAgentOptions: null,
      actionableCounts: null,
    });
    webPushModule.enableConsoleWebPush.mockClear();
    webPushModule.subscribeConsoleWebPush.mockClear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('enables and subscribes only when the project response contains a public key', async () => {
    fetchProjectListMock.mockResolvedValueOnce({
      pjcodes: ['acme'],
      projectUrls: null,
      fleetTaskCreateUrl: null,
      nameWithOwnerByPjcode: null,
      disabledPjcodes: [],
      workflowStoryEntries: null,
      workflowAgentOptions: null,
      actionableCounts: null,
      webPushVapidPublicKey: 'fake-public-key',
    });

    renderHook(() => useConsoleProjectList(false, false));

    await waitFor(() => expect(fetchProjectListMock).toHaveBeenCalled());
    expect(webPushModule.enableConsoleWebPush).toHaveBeenCalledTimes(1);
    expect(webPushModule.subscribeConsoleWebPush).toHaveBeenCalledTimes(1);
  });

  it('does not ask for notification permission when the public key is absent', async () => {
    const requestPermission = jest.fn();
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      value: { permission: 'default', requestPermission },
    });

    renderHook(() => useConsoleProjectList(false, false));

    await waitFor(() => expect(fetchProjectListMock).toHaveBeenCalled());
    await act(async () => Promise.resolve());
    expect(requestPermission).not.toHaveBeenCalled();
    expect(webPushModule.subscribeConsoleWebPush).not.toHaveBeenCalled();
  });
});
