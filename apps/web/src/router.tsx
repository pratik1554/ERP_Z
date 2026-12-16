import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { WorkspacePage } from './pages/WorkspacePage';

const rootRoute = createRootRoute({ component: WorkspacePage });
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: WorkspacePage,
});
const routeTree = rootRoute.addChildren([indexRoute]);

export const router = createRouter({ routeTree });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
