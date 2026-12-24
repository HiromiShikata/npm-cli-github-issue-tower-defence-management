import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { registerV2ShellCache } from './adapter/shell-cache/registerV2ShellCache';
import { AppPage } from './pages/app';
import './index.css';

const rootRoute = createRootRoute();
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: AppPage,
});
const routeTree = rootRoute.addChildren([appRoute]);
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

createRoot(rootElement).render(<RouterProvider router={router} />);
