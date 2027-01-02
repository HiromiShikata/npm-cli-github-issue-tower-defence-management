import { act, renderHook, waitFor } from '@testing-library/react';
import * as consoleApi from '../lib/consoleApi';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { createSubmitRemovalAuditRecord } from '../lib/submitRemovalAudit';
import { loadConsoleProjectSettings } from '../logic/consoleProjectSettings';
import { useConsoleActionQueue } from './useConsoleActionQueue';
import { useConsoleProjectSettings } from './useConsoleProjectSettings';

jest.mock('../lib/consoleApi', () => ({
  ...jest.requireActual('../lib/consoleApi'),
  fetchProjectReadmeConfig: jest.fn(),
  postProjectMaxPreparingUpdate: jest.fn(),
}));

const fetchMock = consoleApi.fetchProjectReadmeConfig as jest.MockedFunction<
  typeof consoleApi.fetchProjectReadmeConfig
>;
const postMock =
  consoleApi.postProjectMaxPreparingUpdate as jest.MockedFunction<
    typeof consoleApi.postProjectMaxPreparingUpdate
  >;

const clearDurableSubmitQueue = async (): Promise<void> => {
  const actions = await durableSubmitQueueStore.listActions();
  await Promise.all(
    actions.map((action) =>
      durableSubmitQueueStore.removeAction(
        action.id,
        createSubmitRemovalAuditRecord(action.id, 'test_cleanup'),
      ),
    ),
  );
};

beforeEach(async () => {
  window.history.replaceState({}, '', '/projects/acme/prs');
  localStorage.clear();
  await clearDurableSubmitQueue();
  fetchMock.mockReset();
  postMock.mockReset();
  postMock.mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('useConsoleProjectSettings offline acceptance', () => {
  it('opens immediately from stored values without waiting for a server answer', () => {
    localStorage.setItem(
      'console-project-settings',
      JSON.stringify({ acme: 7, beta: 11 }),
    );
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    const { result } = renderHook(() =>
      useConsoleProjectSettings(['acme', 'beta']),
    );

    act(() => result.current.open());

    expect(result.current.isOpen).toBe(true);
    expect(result.current.inputValues).toEqual({ acme: '7', beta: '11' });
    expect(result.current.isLoading).toBe(false);
  });

  it('keeps stored values usable when the device is offline and saves the changed value', async () => {
    localStorage.setItem(
      'console-project-settings',
      JSON.stringify({ acme: 7 }),
    );
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));

    act(() => result.current.open());
    act(() => result.current.changeInput('acme', '8'));
    await act(async () => result.current.save());

    expect(result.current.isOpen).toBe(false);
    expect(result.current.error).toBeNull();
    expect(localStorage.getItem('console-project-settings')).toContain('8');
  });

  it('sends only changed projects through the durable action queue', async () => {
    fetchMock
      .mockResolvedValueOnce({ maximumPreparingIssuesCount: 3 })
      .mockResolvedValueOnce({ maximumPreparingIssuesCount: 5 });
    const putAction = jest
      .spyOn(durableSubmitQueueStore, 'putAction')
      .mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useConsoleProjectSettings(['acme', 'beta']),
    );

    act(() => result.current.open());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.changeInput('acme', '4'));
    await act(async () => result.current.save());

    expect(putAction).toHaveBeenCalled();
    expect(putAction).toHaveBeenCalledWith(
      expect.objectContaining({
        pjcode: 'acme',
        maximumPreparingIssuesCount: 4,
      }),
    );
    expect([
      ...new Set(putAction.mock.calls.map(([action]) => action.projectItemId)),
    ]).toEqual(['project-settings:acme']);
    expect(postMock).not.toHaveBeenCalled();
    expect(result.current.isOpen).toBe(false);
  });

  it('does not replace an edited value when a late server value arrives', async () => {
    let resolveServerValue: (value: {
      maximumPreparingIssuesCount: number;
    }) => void = () => undefined;
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveServerValue = resolve;
        }),
    );
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));

    act(() => result.current.open());
    act(() => result.current.changeInput('acme', '9'));
    await act(async () =>
      resolveServerValue({ maximumPreparingIssuesCount: 3 }),
    );

    expect(result.current.inputValues.acme).toBe('9');
  });

  it.each([{ stored: { acme: 7 }, expected: '3' }])(
    'stores every server value for the next open even when $stored was already stored',
    async ({ stored, expected }) => {
      localStorage.setItem('console-project-settings', JSON.stringify(stored));
      fetchMock.mockResolvedValue({ maximumPreparingIssuesCount: 3 });
      const { result } = renderHook(() => useConsoleProjectSettings(['acme']));

      act(() => result.current.open());
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      act(() => result.current.close());
      act(() => result.current.open());

      expect(result.current.inputValues.acme).toBe(expected);
    },
  );

  it('keeps an empty field when no stored value or server value exists', async () => {
    fetchMock.mockResolvedValue({ maximumPreparingIssuesCount: null });
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));

    act(() => result.current.open());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.inputValues).toEqual({ acme: '' });
  });

  it('shows a server rejection in the existing failure display after saving', async () => {
    fetchMock.mockResolvedValue({ maximumPreparingIssuesCount: 3 });
    const fetchDeliveryMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: 'save rejected' }),
    } as Response);
    const { result } = renderHook(() => ({
      settings: useConsoleProjectSettings(['acme']),
      actionQueue: useConsoleActionQueue(),
    }));

    await waitFor(() =>
      expect(result.current.actionQueue.consoleActionQueueHydrated).toBe(true),
    );
    act(() => result.current.settings.open());
    await waitFor(() => expect(result.current.settings.isLoading).toBe(false));
    act(() => result.current.settings.changeInput('acme', '4'));
    await act(async () => result.current.settings.save());
    act(() => window.dispatchEvent(new Event('online')));

    await waitFor(() =>
      expect(result.current.actionQueue.error).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ message: 'Save project settings' }),
        ]),
      ),
    );
    expect(fetchDeliveryMock).toHaveBeenCalledWith(
      '/api/projectsettings',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(result.current.settings.isOpen).toBe(false);
  });

  it('keeps a save that failed on the network out of the failure display', async () => {
    fetchMock.mockResolvedValue({ maximumPreparingIssuesCount: 3 });
    const fetchDeliveryMock = jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => ({
      settings: useConsoleProjectSettings(['acme']),
      actionQueue: useConsoleActionQueue(),
    }));

    await waitFor(() =>
      expect(result.current.actionQueue.consoleActionQueueHydrated).toBe(true),
    );
    act(() => result.current.settings.open());
    await waitFor(() => expect(result.current.settings.isLoading).toBe(false));
    act(() => result.current.settings.changeInput('acme', '4'));
    await act(async () => result.current.settings.save());

    await waitFor(() =>
      expect(fetchDeliveryMock).toHaveBeenCalledWith(
        '/api/projectsettings',
        expect.objectContaining({ method: 'POST' }),
      ),
    );
    expect(result.current.actionQueue.error).toEqual([]);
    expect(result.current.settings.isOpen).toBe(false);
  });

  it('stores server values for the next open and uses them before a later server answer', async () => {
    fetchMock.mockResolvedValueOnce({ maximumPreparingIssuesCount: 6 });
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));

    act(() => result.current.open());
    await waitFor(() =>
      expect(loadConsoleProjectSettings(['acme'])).toEqual({ acme: '6' }),
    );
    act(() => result.current.close());

    fetchMock.mockImplementation(() => new Promise(() => undefined));
    act(() => result.current.open());

    expect(result.current.inputValues).toEqual({ acme: '6' });
    expect(result.current.isLoading).toBe(false);
  });

  it.each([
    {
      label: 'a stored value',
      stored: { acme: 9 },
      expectedBeforeServer: { acme: '9' },
      touched: false,
      expectedAfterServer: { acme: '9' },
    },
    {
      label: 'no stored value',
      stored: {},
      expectedBeforeServer: { acme: '' },
      touched: false,
      expectedAfterServer: { acme: '3' },
    },
    {
      label: 'no stored value after the owner clears the field',
      stored: {},
      expectedBeforeServer: { acme: '' },
      touched: true,
      expectedAfterServer: { acme: '' },
    },
  ])(
    'does not overwrite $label while a late server value arrives, and fills only an empty field',
    async ({ stored, expectedBeforeServer, touched, expectedAfterServer }) => {
      const hadStoredValue = Object.hasOwn(stored, 'acme');
      localStorage.setItem('console-project-settings', JSON.stringify(stored));
      let resolveServerValue: (value: {
        maximumPreparingIssuesCount: number;
      }) => void = () => undefined;
      fetchMock.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveServerValue = resolve;
          }),
      );
      const { result } = renderHook(() => useConsoleProjectSettings(['acme']));

      act(() => result.current.open());
      expect(result.current.inputValues).toEqual(expectedBeforeServer);
      if (touched) act(() => result.current.changeInput('acme', ''));

      await act(async () => {
        resolveServerValue({ maximumPreparingIssuesCount: 3 });
      });

      expect(result.current.inputValues).toEqual(
        hadStoredValue ? { acme: '9' } : expectedAfterServer,
      );
    },
  );

  it('saves an offline value through the durable queue once', async () => {
    fetchMock.mockResolvedValue({ maximumPreparingIssuesCount: 3 });
    const putAction = jest
      .spyOn(durableSubmitQueueStore, 'putAction')
      .mockResolvedValue(undefined);
    const { result, unmount } = renderHook(() =>
      useConsoleProjectSettings(['acme']),
    );

    act(() => result.current.open());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.changeInput('acme', '8'));
    await act(async () => result.current.save());
    unmount();

    expect(putAction).toHaveBeenCalledTimes(1);
    expect(putAction).toHaveBeenCalledWith(
      expect.objectContaining({
        pjcode: 'acme',
        maximumPreparingIssuesCount: 8,
      }),
    );
  });
});
