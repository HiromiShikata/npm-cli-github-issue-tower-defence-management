/** @vitest-environment jsdom */
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { AppShell } from './index';

const { useRejectedOperationList } = vi.hoisted(() => ({
  useRejectedOperationList: vi.fn(
    (_pjcode: string, _screenUrl: string, _projectItemId?: string) => ({
      entries: [],
      failure: null,
      resend: async () => undefined,
      discard: async () => undefined,
    }),
  ),
}));

vi.mock('../../adapter/repository/useRejectedOperationList', () => ({
  useRejectedOperationList,
}));
vi.mock('../../adapter/repository/useRejectedOperationCount', () => ({
  useRejectedOperationCount: () => ({ kind: 'loading' }),
}));
vi.mock('./adapter/presentation/ConsoleHeader', () => ({
  ConsoleHeader: () => null,
}));

describe('AppShell', () => {
  it('redraws under the screen URL the item detail screen listens for', async () => {
    window.history.replaceState({}, '', '/v2/projects/project/items/item?k=t');
    const rootRoute = createRootRoute();
    const itemRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/projects/$pjcode/items/$projectItemId',
      component: AppShell,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([itemRoute]),
      basepath: '/v2',
      history: createBrowserHistory(),
    });
    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      await router.load();
      root.render(<RouterProvider router={router} />);
    });

    await vi.waitFor(() => expect(useRejectedOperationList).toHaveBeenCalled());
    expect(useRejectedOperationList.mock.lastCall?.[1]).toBe(
      `${window.location.pathname}${window.location.search}`,
    );
    act(() => root.unmount());
  });
});
