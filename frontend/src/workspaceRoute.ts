/** Typed workspace URLs for the existing student views; the app's open flow stays the only navigation loader. */
import { createBrowserHistory, createRoute, createRootRoute, createRouter } from '@tanstack/react-router';
import { useSyncExternalStore } from 'react';

export type WorkspaceRoute =
  | { view: 'home' }
  | { view: 'library' }
  | { view: 'search' }
  | { view: 'settings' }
  | { view: 'chat'; threadId: string; messageId?: string }
  | { view: 'notebook'; folderId: string }
  | { view: 'artifact'; folderId: string; artifactId: string }

const rootRoute = createRootRoute({});
const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: '/' });
const chatRoute = createRoute({ getParentRoute: () => rootRoute, path: '/chats/$threadId' });
const notebookRoute = createRoute({ getParentRoute: () => rootRoute, path: '/notebooks/$folderId' });
const artifactRoute = createRoute({ getParentRoute: () => rootRoute, path: '/notebooks/$folderId/artifacts/$artifactId' });
const libraryRoute = createRoute({ getParentRoute: () => rootRoute, path: '/library' });
const searchRoute = createRoute({ getParentRoute: () => rootRoute, path: '/search' });
const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings' });
// The /pilot hosting alias renders the same typed views.
const pilotHomeRoute = createRoute({ getParentRoute: () => rootRoute, path: '/pilot/' });
const pilotChatRoute = createRoute({ getParentRoute: () => rootRoute, path: '/pilot/chats/$threadId' });
const pilotNotebookRoute = createRoute({ getParentRoute: () => rootRoute, path: '/pilot/notebooks/$folderId' });
const pilotArtifactRoute = createRoute({ getParentRoute: () => rootRoute, path: '/pilot/notebooks/$folderId/artifacts/$artifactId' });
const pilotLibraryRoute = createRoute({ getParentRoute: () => rootRoute, path: '/pilot/library' });
const pilotSearchRoute = createRoute({ getParentRoute: () => rootRoute, path: '/pilot/search' });
const pilotSettingsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/pilot/settings' });

const routeTree = rootRoute.addChildren([homeRoute, chatRoute, notebookRoute, artifactRoute,
  libraryRoute, searchRoute, settingsRoute, pilotHomeRoute, pilotChatRoute, pilotNotebookRoute,
  pilotArtifactRoute, pilotLibraryRoute, pilotSearchRoute, pilotSettingsRoute]);

/** Browser history owned by the typed route tree; back/forward and refresh stay exact. */
export const workspaceRouter = createRouter({ routeTree, history: createBrowserHistory() });

/** Parse one recognized student view; unrecognized hosting paths render the public default. */
export function parseWorkspaceRoute(pathname: string, search = ''): WorkspaceRoute {
  let path = pathname.length > 1 && pathname.endsWith('/') && !pathname.startsWith('/pilot/')
    ? pathname.slice(0, -1) : pathname;
  if (path === '/pilot') return { view: 'home' };
  if (path.startsWith('/pilot/')) path = path.slice('/pilot'.length);
  if (path === '/' || path === '') return { view: 'home' };
  if (path === '/library') return { view: 'library' };
  if (path === '/search') return { view: 'search' };
  if (path === '/settings') return { view: 'settings' };
  try {
    const chat = path.match(/^\/chats\/([^/]+)$/);
    if (chat) {
      const threadId = decodeURIComponent(chat[1]);
      if (threadId && !threadId.includes('/') && !threadId.startsWith('.')) {
        const messageId = new URLSearchParams(search).get('message');
        return messageId ? { view: 'chat', threadId, messageId } : { view: 'chat', threadId };
      }
    }
    const folder = path.match(/^\/notebooks\/([^/]+)$/);
    if (folder) {
      const folderId = decodeURIComponent(folder[1]);
      if (folderId && !folderId.includes('/') && !folderId.startsWith('.')) return { view: 'notebook', folderId };
    }
    const artifact = path.match(/^\/notebooks\/([^/]+)\/artifacts\/([^/]+)$/);
    if (artifact) {
      const folderId = decodeURIComponent(artifact[1]);
      const artifactId = decodeURIComponent(artifact[2]);
      if (folderId && !folderId.includes('/') && !folderId.startsWith('.')
        && artifactId && !artifactId.includes('/') && !artifactId.startsWith('.')) {
        return { view: 'artifact', folderId, artifactId };
      }
    }
  } catch { /* Malformed identities render the public default. */ }
  return { view: 'home' };
}

/** Build one recognized view path; identities are percent-encoded exactly once. */
export function workspacePath(route: WorkspaceRoute): string {
  if (route.view === 'chat') {
    const path = `/chats/${encodeURIComponent(route.threadId)}`;
    return route.messageId ? `${path}?message=${encodeURIComponent(route.messageId)}` : path;
  }
  if (route.view === 'notebook') return `/notebooks/${encodeURIComponent(route.folderId)}`;
  if (route.view === 'artifact') {
    return `/notebooks/${encodeURIComponent(route.folderId)}/artifacts/${encodeURIComponent(route.artifactId)}`;
  }
  if (route.view === 'home') return '/';
  return `/${route.view}`;
}

/** The current typed route of this tab. */
export function currentWorkspaceRoute(): WorkspaceRoute {
  const { pathname, search } = workspaceRouter.history.location;
  return parseWorkspaceRoute(pathname, search);
}

/** Push one workspace route; same-path pushes are ignored to keep history clean. */
export function openWorkspaceRoute(route: WorkspaceRoute, options: { replace?: boolean } = {}): void {
  const { pathname, search } = workspaceRouter.history.location;
  const base = pathname === '/pilot' || pathname.startsWith('/pilot/') ? '/pilot' : '';
  const target = base + workspacePath(route);
  if (pathname + search === target) return;
  if (options.replace) workspaceRouter.history.replace(target);
  else workspaceRouter.history.push(target);
}

/** React binding: re-render on every typed URL change, including back/forward. */
export function useWorkspaceRoute(): WorkspaceRoute {
  const location = useSyncExternalStore(
    done => workspaceRouter.history.subscribe(done),
    () => workspaceRouter.history.location.pathname + workspaceRouter.history.location.search,
    () => workspaceRouter.history.location.pathname + workspaceRouter.history.location.search,
  );
  const query = location.indexOf('?');
  return query < 0 ? parseWorkspaceRoute(location) : parseWorkspaceRoute(location.slice(0, query), location.slice(query));
}
