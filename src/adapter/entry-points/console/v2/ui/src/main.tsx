import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { DexieLocalStoreDatabase } from './adapter/repository/dexieLocalStoreDatabase';
import { requestDurableStorage } from './adapter/repository/requestDurableStorage';
import { registerV2ShellCache } from './adapter/shell-cache/registerV2ShellCache';
import { isProjectSyncEnabled } from './adapter/sync-worker/projectSyncFlag';
import { startProjectSyncWorkerClient } from './adapter/sync-worker/projectSyncWorkerClient';
import { projectCodeFromPathname } from './adapter/sync-worker/projectSyncWorkerPath';
import {
  createScopeSyncWorkerSignalSource,
  forwardVisibleAgainToSyncWorker,
} from './adapter/sync-worker/syncWorkerSignal';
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

void new DexieLocalStoreDatabase(window.indexedDB)
  .open()
  .catch((error: unknown) => {
    console.error(error);
  });

const projectCode = projectCodeFromPathname(window.location.pathname);
const projectSyncEnabled = isProjectSyncEnabled(window.localStorage);

if (projectSyncEnabled) {
  void requestDurableStorage().catch((error: unknown) => {
    console.error(error);
  });
}

if (projectSyncEnabled && projectCode !== null) {
  const signalSource = createScopeSyncWorkerSignalSource(window);
  const workerClient = startProjectSyncWorkerClient({
    pjcode: projectCode,
    baseUrl: window.location.origin,
    signalSource,
    onGeneratedAt: (generatedAt) => {
      window.localStorage.setItem('console-snapshot-generated-at', generatedAt);
      window.dispatchEvent(
        new CustomEvent('console-snapshot-generated-at', {
          detail: generatedAt,
        }),
      );
    },
    createWorker: () =>
      new Worker(
        new URL('./adapter/sync-worker/syncWorkerEntry.ts', import.meta.url),
        { type: 'module' },
      ),
  });
  forwardVisibleAgainToSyncWorker(document, workerClient);
}
void registerV2ShellCache(
  'serviceWorker' in navigator ? navigator.serviceWorker : undefined,
).then((outcome) => {
  if (outcome.kind === 'failed') {
    console.error(outcome.error);
  }
});

createRoot(rootElement).render(<RouterProvider router={router} />);
