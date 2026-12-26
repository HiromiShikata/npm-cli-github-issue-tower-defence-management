import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { DexieLocalStoreDatabase } from './adapter/repository/dexieLocalStoreDatabase';
import { registerV2ShellCache } from './adapter/shell-cache/registerV2ShellCache';
import { AppPage } from './pages/app';
import { AppShell } from './pages/app-shell';
import { ProjectItemDetailPage } from './pages/project-item-detail';
import { ProjectSettingsPage } from './pages/project-settings';
import { ProjectTabPage } from './pages/project-tab';
import './index.css';

const rootRoute = createRootRoute();
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: AppPage,
});
const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$pjcode',
  component: AppShell,
});
const projectTabRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '$tabSegment',
  component: ProjectTabPage,
});
const projectItemDetailRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: 'items/$projectItemId',
  component: ProjectItemDetailPage,
});
const projectSettingsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: 'settings',
  component: ProjectSettingsPage,
});
const routeTree = rootRoute.addChildren([
  appRoute,
  projectRoute.addChildren([
    projectTabRoute,
    projectItemDetailRoute,
    projectSettingsRoute,
  ]),
]);
const router = createRouter({ routeTree, basepath: '/v2' });
const rootElement = document.getElementById('root');

if (!rootElement) throw new Error('The app root element is missing');

void registerV2ShellCache(
  'serviceWorker' in navigator ? navigator.serviceWorker : undefined,
).then((outcome) => {
  if (outcome.kind === 'failed') {
    console.error(outcome.error);
  }
});

void new DexieLocalStoreDatabase(window.indexedDB)
  .open()
  .catch((error: unknown) => {
    console.error(error);
  })
  .then(() => {
    createRoot(rootElement).render(<RouterProvider router={router} />);
  });
