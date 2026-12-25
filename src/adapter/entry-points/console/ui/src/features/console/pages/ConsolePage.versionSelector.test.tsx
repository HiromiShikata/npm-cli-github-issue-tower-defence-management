import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  flushPersistedConsoleActions,
  savePersistedConsoleActions,
  whenPersistedWritesSettled,
} from '../hooks/consoleActionDelivery';
import { ConsolePage } from './ConsolePage';

jest.mock('../lib/navigation', () => ({
  navigateReplace: jest.fn(),
  navigateAssign: jest.fn(),
  navigatePush: jest.fn(),
  navigateReplaceState: jest.fn(),
}));

const installFetch = (): void => {
  global.fetch = jest.fn(async (url: string) => {
    if (url === '/api/projects') {
      return { ok: true, status: 200, json: async () => ({ pjcodes: ['demo-project'], disabledPjcodes: [] }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        pjcode: 'demo-project',
        generatedAt: '2026-06-19T00:00:00.000Z',
        statusOptions: [],
        agentOptions: [],
        storyOptions: [],
        storyColors: {},
        storyOrder: [],
        stories: [],
        items: [],
      }),
    };
  }) as unknown as typeof fetch;
};

describe('ConsolePage version selector', () => {
  const originalLocation = window.location;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    installFetch();
  });

  afterEach(async () => {
    savePersistedConsoleActions([]);
    await whenPersistedWritesSettled();
    await flushPersistedConsoleActions();
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    jest.restoreAllMocks();
    sessionStorage.clear();
  });

  it('shows the selector for a project and stores V2 when selected', async () => {
    const assign = jest.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, assign },
    });
    window.history.replaceState({}, '', '/projects/demo-project/prs');
    render(<ConsolePage />);

    const selector = await screen.findByRole('combobox', { name: 'Console version' });
    fireEvent.change(selector, { target: { value: 'v2' } });

    await waitFor(() => {
      expect(localStorage.getItem('tdpm-console-version')).toBe('v2');
    });
    expect(assign).toHaveBeenCalledWith('/v2/projects/demo-project/prs');
  });

  it('does not show the selector without a project code', () => {
    window.history.replaceState({}, '', '/');
    render(<ConsolePage />);

    expect(screen.queryByRole('combobox', { name: 'Console version' })).toBeNull();
  });
});
