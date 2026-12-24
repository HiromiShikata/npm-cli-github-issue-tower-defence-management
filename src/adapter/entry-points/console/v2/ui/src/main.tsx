import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { AppPage } from './pages/app';
import './index.css';

const rootRoute = createRootRoute();
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: AppPage,
});
const routeTree = rootRoute.addChildren([appRoute]);
const router = createRouter({ routeTree });
const rootElement = document.getElementById('root');

if (!rootElement) throw new Error('The app root element is missing');

createRoot(rootElement).render(<RouterProvider router={router} />);
