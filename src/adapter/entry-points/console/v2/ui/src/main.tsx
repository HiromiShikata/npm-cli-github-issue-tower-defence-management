import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { dexieOpenLocalStore } from './adapter/repository/dexieLocalStore';
import { DexieLocalStoreDatabase } from './adapter/repository/dexieLocalStoreDatabase';
import { createHttpServerGateway } from './adapter/repository/httpServerGateway';
import { requestDurableStorage } from './adapter/repository/requestDurableStorage';
import { registerV2ShellCache } from './adapter/shell-cache/registerV2ShellCache';
import { isProjectSyncEnabled } from './adapter/sync-worker/projectSyncFlag';
import { startProjectSyncWorkerClient } from './adapter/sync-worker/projectSyncWorkerClient';
import { projectCodeFromPathname } from './adapter/sync-worker/projectSyncWorkerPath';
import {
  createScopeSyncWorkerSignalSource,
  forwardVisibleAgainToSyncWorker,
} from './adapter/sync-worker/syncWorkerSignal';
import { createWebLocksSyncLockManager } from './adapter/sync-worker/webLocksSyncLockManager';
import { AppPage } from './pages/app';
import { AppShell } from './pages/app-shell';
import { ProjectItemDetailPage } from './pages/project-item-detail';
import { ProjectSettingsPage } from './pages/project-settings';
import { ProjectTabPage } from './pages/project-tab';
import { projectSyncOnAppStart } from './usecase/projectSyncOnAppStart';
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

const projectCodeMatch = window.location.pathname.match(/\/projects\/([^/]+)/);
if (projectCodeMatch?.[1]) {
  void dexieOpenLocalStore()
    .then((localStore) => {
      const pjcode = decodeURIComponent(projectCodeMatch[1]);
      const sync = projectSyncOnAppStart({
        localStore: localStore.repositories,
        serverGateway: createHttpServerGateway({
          baseUrl: window.location.origin,
          fetch: window.fetch.bind(window),
        }),
        clock: { now: () => new Date() },
        isOnline: () => navigator.onLine,
      });
      const run = () =>
        createWebLocksSyncLockManager(navigator.locks).runExclusively(
          `project:${pjcode}`,
          () => sync(pjcode),
        );
      void run().catch(console.error);
      window.addEventListener('online', () => void run().catch(console.error));
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible')
          void run().catch(console.error);
      });
      window.setInterval(() => void run().catch(console.error), 60000);
    })
    .catch(console.error);
}

createRoot(rootElement).render(<RouterProvider router={router} />);
