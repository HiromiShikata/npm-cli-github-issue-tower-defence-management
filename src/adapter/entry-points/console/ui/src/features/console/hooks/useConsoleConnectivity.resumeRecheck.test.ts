// The modules are loaded after the registry is reset and the diagnostics mock is
// registered. A static import would load clientDiagnostics first (the shared
// jest setup already loads it), so the hook would keep the real module.
jest.resetModules();
const mockRecordClientDiagnostic: jest.Mock = jest.fn();
jest.doMock('../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: mockRecordClientDiagnostic,
}));
const { act, renderHook } = require('@testing-library/react');
const { useConsoleConnectivity } = require('./useConsoleConnectivity');

describe('useConsoleConnectivity resume behavior', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockRecordClientDiagnostic.mockClear();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('probes immediately when an offline page becomes visible or focused', () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    const probeOnline = jest.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline, onOnline: jest.fn() }),
    );

    act(() => {
      result.current.reportOffline();
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(probeOnline).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(probeOnline).toHaveBeenCalledTimes(2);
  });

  it('records offline and online connectivity changes with reasons', async () => {
    const probeOnline = jest.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useConsoleConnectivity({ probeOnline, onOnline: jest.fn() }),
    );

    act(() => {
      result.current.reportOffline();
    });
    await act(async () => {
      result.current.checkNow();
      await Promise.resolve();
    });

    expect(mockRecordClientDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'connectivity_changed',
        to: 'offline',
        reason: expect.any(String),
      }),
    );
    expect(mockRecordClientDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'connectivity_changed',
        to: 'online',
        reason: expect.any(String),
      }),
    );
    for (const call of mockRecordClientDiagnostic.mock.calls) {
      if (call[0]?.type === 'connectivity_changed') {
        expect(call[0].reason).not.toBe('');
        expect(call[0]).toHaveProperty('to');
      }
    }
  });
});
