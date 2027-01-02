import { sessionId } from './services/session';
import React, { lazy, Suspense, useRef } from 'react';
import { PlatformProvider, usePlatform } from './context/PlatformContext';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { JoinProject } from './components/ProjectInvites';
import { InviteBanner } from './components/InviteBanner';
import { DemoModeBanner } from './components/DemoModeBanner';
import './workspace.css';
import './portal.css';

// Login is small and on the critical path — keep it synchronous
import { Login } from './pages/Login';

// Fetch the workspace in parallel with session verification. Keep sign-in and
// shared links independent of the authenticated bundle.
const loadWorkspace = () => import('./WorkspacePages');
const WorkspacePages = lazy(loadWorkspace);
function warmWorkspace() {
  void loadWorkspace().catch(() => { /* React retries on mount */ });
}

const ShareView          = lazy(() => import('./pages/ShareView').then(m => ({ default: m.ShareView })));

/** Minimal spinner shown while a lazy page chunk is loading. */
function PageLoader() {
  return (
    <div className="flex-1 flex items-center justify-center">
      <div className="w-5 h-5 rounded-full border-2 border-zinc-700 border-t-zinc-300 animate-spin" />
    </div>
  );
}

const AppContent: React.FC = () => {
  const { user, currentPage, authReady } = usePlatform();
  React.useEffect(() => {
    if (user || sessionId()) warmWorkspace();
  }, [user?.id]);
  const drawer = useRef<HTMLDialogElement>(null);

  // Public, auth-free share routes: /share/{type}/{id}?token=...
  if (window.location.pathname.startsWith('/share/') || window.location.hash.startsWith('#/share/')) {
    return (
      <div className="workspace portal-page public-view">
        <Suspense fallback={<PageLoader />}>
          <ShareView />
        </Suspense>
      </div>
    );
  }

  // Hydration gate: never redirect to login before the stored session
  // has been validated, or a hard reload will flash-kick real sessions.
  if (!authReady) {
    return (
      <div className="workspace flex h-dvh w-full items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-6 h-6 rounded-full border-2 border-zinc-700 border-t-zinc-300 animate-spin" />
          <p className="text-xs text-zinc-500 font-mono">Restoring session…</p>
        </div>
      </div>
    );
  }

  // Hard guard: never render protected pages without a user
  if (!user) {
    return (
      <div className="workspace auth-shell" onFocusCapture={warmWorkspace} onPointerDownCapture={warmWorkspace}>
        <DemoModeBanner />
        <Login />
      </div>
    );
  }

  return (
    <div className="workspace flex h-dvh overflow-hidden">
      <Sidebar />
      <dialog ref={drawer} className="navigation-drawer" aria-label="Navigation"
        onClick={event => { if (event.target === drawer.current) drawer.current?.close(); }}>
        <Sidebar onClose={() => drawer.current?.close()} />
      </dialog>
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
        <Header onOpenNavigation={() => drawer.current?.showModal()} />
        <DemoModeBanner />
        <InviteBanner />
        <JoinProject />
        <main key={currentPage} data-page={currentPage}
          className={`workspace-content flex-1 overflow-auto ${currentPage === 'dashboard' ? '' : 'portal-page'}`}>
          <Suspense fallback={<PageLoader />}>
            <WorkspacePages currentPage={currentPage} />
          </Suspense>
        </main>
      </div>
    </div>
  );
};

export default function App() {
  return (
    <PlatformProvider>
      <AppContent />
    </PlatformProvider>
  );
}
