import { act, renderHook, waitFor } from '@testing-library/react';
import * as consoleApi from '../lib/consoleApi';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import * as consoleActionDelivery from './consoleActionDelivery';
import { useConsoleProjectSettings } from './useConsoleProjectSettings';

jest.mock('../lib/consoleApi', () => ({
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
const queueMock = jest.spyOn(durableSubmitQueueStore, 'putAction');

beforeEach(() => {
  window.history.replaceState({}, '', '/projects/acme/prs');
  localStorage.clear();
  fetchMock.mockResolvedValue({ maximumPreparingIssuesCount: 3 });
  postMock.mockResolvedValue(undefined);
});

afterEach(() => {
  jest.clearAllMocks();
});

describe('useConsoleProjectSettings', () => {
  it('starts closed with empty state', () => {
    const { result } = renderHook(() =>
      useConsoleProjectSettings(['acme', 'beta']),
    );
    expect(result.current.isOpen).toBe(false);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isSaving).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.inputValues).toEqual({});
  });

  it('open sets isOpen true and pushes #settings to the URL', async () => {
    const { result } = renderHook(() =>
      useConsoleProjectSettings(['acme', 'beta']),
    );
    act(() => {
      result.current.open();
    });
    expect(result.current.isOpen).toBe(true);
    expect(window.location.hash).toBe('#settings');
  });

  it('open shows stored values for all pjcodes immediately', async () => {
    localStorage.setItem(
      'console-project-settings',
      JSON.stringify({ acme: 3, beta: 5 }),
    );
    fetchMock
      .mockResolvedValueOnce({ maximumPreparingIssuesCount: 3 })
      .mockResolvedValueOnce({ maximumPreparingIssuesCount: 5 });
    const { result } = renderHook(() =>
      useConsoleProjectSettings(['acme', 'beta']),
    );
    act(() => {
      result.current.open();
    });
    expect(result.current.inputValues).toEqual({ acme: '3', beta: '5' });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.inputValues).toEqual({ acme: '3', beta: '5' });
    expect(fetchMock).toHaveBeenCalledWith('acme');
    expect(fetchMock).toHaveBeenCalledWith('beta');
  });

  it('open with empty pjcodes populates empty inputValues', async () => {
    const { result } = renderHook(() => useConsoleProjectSettings([]));
    act(() => {
      result.current.open();
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.inputValues).toEqual({});
  });

  it('open keeps stored values when fetch fails', async () => {
    localStorage.setItem(
      'console-project-settings',
      JSON.stringify({ acme: 5 }),
    );
    fetchMock.mockRejectedValue(new Error('network failure'));
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => {
      result.current.open();
    });
    expect(result.current.inputValues).toEqual({ acme: '5' });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.error).toBeNull();
  });

  it('open keeps stored values visible when fetch fails', async () => {
    localStorage.setItem(
      'console-project-settings',
      JSON.stringify({ acme: 5 }),
    );
    fetchMock.mockRejectedValue(new Error('network failure'));
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => {
      result.current.open();
    });
    expect(result.current.inputValues).toEqual({ acme: '5' });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.error).toBeNull();
  });

  it('open keeps an empty stored value when maximumPreparingIssuesCount is null', async () => {
    localStorage.setItem('console-project-settings', JSON.stringify({}));
    fetchMock.mockResolvedValue({ maximumPreparingIssuesCount: null });
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => {
      result.current.open();
    });
    expect(result.current.inputValues).toEqual({ acme: '' });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.inputValues).toEqual({ acme: '' });
  });

  it('close sets isOpen false, clears error, and restores the URL', async () => {
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => {
      result.current.open();
    });
    expect(result.current.isLoading).toBe(false);
    act(() => {
      result.current.close();
    });
    expect(result.current.isOpen).toBe(false);
    expect(result.current.error).toBeNull();
    expect(window.location.hash).toBe('');
  });

  it('close restores the hash that was set before open was called', async () => {
    window.history.replaceState({}, '', '/projects/acme/prs#item/PVTI_123');
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => {
      result.current.open();
    });
    expect(window.location.hash).toBe('#settings');
    act(() => {
      result.current.close();
    });
    expect(window.location.hash).toBe('#item/PVTI_123');
  });

  it('close replaces the #settings entry so pressing back does not reopen the modal', () => {
    const replaceStateSpy = jest.spyOn(window.history, 'replaceState');
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => {
      result.current.open();
    });
    act(() => {
      result.current.close();
    });
    expect(replaceStateSpy).toHaveBeenCalledWith({}, '', '/projects/acme/prs');
    replaceStateSpy.mockRestore();
  });

  it('save replaces the #settings entry so pressing back does not reopen the modal', async () => {
    fetchMock.mockResolvedValue({ maximumPreparingIssuesCount: 5 });
    const replaceStateSpy = jest.spyOn(window.history, 'replaceState');
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => {
      result.current.open();
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(async () => {
      await result.current.save();
    });
    expect(replaceStateSpy).toHaveBeenCalledWith({}, '', '/projects/acme/prs');
    replaceStateSpy.mockRestore();
  });

  it('changeInput updates inputValues for the specified pjcode', async () => {
    const { result } = renderHook(() =>
      useConsoleProjectSettings(['acme', 'beta']),
    );
    act(() => {
      result.current.open();
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => {
      result.current.changeInput('acme', '7');
    });
    expect(result.current.inputValues.acme).toBe('7');
  });

  it('save queues only changed project values, restores URL, and closes modal on success', async () => {
    localStorage.setItem(
      'console-project-settings',
      JSON.stringify({ acme: 3, beta: 5 }),
    );
    const { result } = renderHook(() =>
      useConsoleProjectSettings(['acme', 'beta']),
    );
    act(() => {
      result.current.open();
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => {
      result.current.changeInput('acme', '7');
    });
    await act(async () => {
      await result.current.save();
    });
    expect(queueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        pjcode: 'acme',
        maximumPreparingIssuesCount: 7,
      }),
    );
    expect(
      queueMock.mock.calls.every(
        ([action]) => action.projectItemId === 'project-settings:acme',
      ),
    ).toBe(true);
    expect(result.current.isOpen).toBe(false);
    expect(result.current.isSaving).toBe(false);
    expect(window.location.hash).toBe('');
  });

  it('assigns a distinct action id to each save so the second value is executed', async () => {
    localStorage.setItem(
      'console-project-settings',
      JSON.stringify({ acme: 3 }),
    );
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => result.current.open());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.changeInput('acme', '4'));
    await act(async () => result.current.save());
    act(() => result.current.open());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.changeInput('acme', '5'));
    await act(async () => result.current.save());
    const actionIds = queueMock.mock.calls.map(([action]) => action.id);
    expect(actionIds).toHaveLength(2);
    expect(actionIds[0]).not.toBe(actionIds[1]);
  });

  it('starts delivery within two seconds when an online save is made', async () => {
    const replaySpy = jest
      .spyOn(consoleActionDelivery, 'requestConsoleReplay')
      .mockImplementation(() => undefined);
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => result.current.open());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.changeInput('acme', '4'));
    await act(async () => result.current.save());
    expect(replaySpy).toHaveBeenCalledTimes(1);
  });

  it('sends the terminal identifier and an increasing sequence with each save', async () => {
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => result.current.open());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.changeInput('acme', '4'));
    await act(async () => result.current.save());
    act(() => result.current.open());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.changeInput('acme', '5'));
    await act(async () => result.current.save());
    const bodies = queueMock.mock.calls.map(
      ([action]) =>
        action.requestBody as { clientId: string; sequence: number },
    );
    expect(bodies).toHaveLength(2);
    const [first, second] = bodies;
    expect(first?.clientId).toEqual(expect.any(String));
    expect(second?.clientId).toBe(first?.clientId);
    expect(second?.sequence).toBe((first?.sequence ?? 0) + 1);
  });

  it('keeps the sequence increasing when the terminal cannot store it', async () => {
    window.localStorage.setItem(
      'console-project-settings-save-order',
      JSON.stringify({ clientId: 'terminal-unstorable', sequence: 1 }),
    );
    const originalSetItem = Storage.prototype.setItem;
    const setItemSpy = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === 'console-project-settings-save-order') {
          throw new Error('storage unavailable');
        }
        originalSetItem.call(this, key, value);
      });
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => result.current.open());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.changeInput('acme', '4'));
    await act(async () => result.current.save());
    act(() => result.current.open());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.changeInput('acme', '5'));
    await act(async () => result.current.save());
    setItemSpy.mockRestore();
    const bodies = queueMock.mock.calls.map(
      ([action]) =>
        action.requestBody as { clientId: string; sequence: number },
    );
    expect(bodies).toHaveLength(2);
    const [first, second] = bodies;
    expect(second?.clientId).toBe(first?.clientId);
    expect(second?.sequence).toBeGreaterThan(first?.sequence ?? 0);
  });
  it('keeps only the newest unsent save of a project in the queue', async () => {
    jest
      .spyOn(consoleActionDelivery, 'flushPersistedConsoleActions')
      .mockResolvedValue('drained');
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => result.current.open());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.changeInput('acme', '4'));
    await act(async () => result.current.save());
    act(() => result.current.open());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.changeInput('acme', '5'));
    await act(async () => result.current.save());
    const unsent = consoleActionDelivery
      .loadUnsettledConsoleActions()
      .filter((action) => action.projectItemId === 'project-settings:acme');
    expect(unsent).toHaveLength(1);
    expect(unsent[0]?.requestBody.maximumPreparingIssuesCount).toBe(5);
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
  });

  it('save skips projects with empty or invalid values', async () => {
    fetchMock.mockResolvedValue({ maximumPreparingIssuesCount: null });
    const { result } = renderHook(() =>
      useConsoleProjectSettings(['acme', 'beta']),
    );
    act(() => {
      result.current.open();
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => {
      result.current.changeInput('acme', '5');
    });
    await act(async () => {
      await result.current.save();
    });
    expect(queueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        pjcode: 'acme',
        maximumPreparingIssuesCount: 5,
      }),
    );
    expect(
      queueMock.mock.calls.every(
        ([action]) => action.projectItemId === 'project-settings:acme',
      ),
    ).toBe(true);
  });

  it('save includes projects with value 0 (to disable auto-preparation)', async () => {
    fetchMock.mockResolvedValue({ maximumPreparingIssuesCount: null });
    const { result } = renderHook(() =>
      useConsoleProjectSettings(['acme', 'beta']),
    );
    act(() => {
      result.current.open();
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => {
      result.current.changeInput('acme', '0');
    });
    await act(async () => {
      await result.current.save();
    });
    expect(queueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        pjcode: 'acme',
        maximumPreparingIssuesCount: 0,
      }),
    );
    expect(
      queueMock.mock.calls.every(
        ([action]) => action.projectItemId === 'project-settings:acme',
      ),
    ).toBe(true);
  });

  it('save sets error when queueing fails', async () => {
    fetchMock.mockResolvedValue({ maximumPreparingIssuesCount: 3 });
    queueMock.mockRejectedValue(new Error('save failed'));
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => {
      result.current.open();
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => {
      result.current.changeInput('acme', '4');
    });
    await act(async () => {
      await result.current.save();
    });
    expect(result.current.error).toBe('save failed');
    expect(result.current.isSaving).toBe(false);
    expect(result.current.isOpen).toBe(true);
  });

  it('Escape key triggers close when modal is open', async () => {
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => {
      result.current.open();
    });
    expect(result.current.isOpen).toBe(true);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(result.current.isOpen).toBe(false);
  });

  it('Escape key is ignored when modal is closed', () => {
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(result.current.isOpen).toBe(false);
  });

  it('initializes as open when the URL hash is #settings on mount', async () => {
    window.history.replaceState({}, '', '/projects/acme/prs#settings');
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    expect(result.current.isOpen).toBe(true);
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(fetchMock).toHaveBeenCalledWith('acme');
  });

  it('closes via popstate when hash changes away from #settings', async () => {
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    act(() => {
      result.current.open();
    });
    expect(result.current.isOpen).toBe(true);
    act(() => {
      window.history.replaceState({}, '', '/projects/acme/prs');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(result.current.isOpen).toBe(false);
  });

  it('opens via hashchange when hash changes to #settings', async () => {
    const { result } = renderHook(() => useConsoleProjectSettings(['acme']));
    expect(result.current.isOpen).toBe(false);
    act(() => {
      window.history.replaceState({}, '', '/projects/acme/prs#settings');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(result.current.isOpen).toBe(true);
  });
});
