import { useState, useEffect, useRef } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Menu } from 'lucide-react';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { authApi, getCurrentUser, clearTokens } from '../../services/api';
import { useAuthContext } from '../../contexts/AuthContext';
import { useIdleLogout } from '../../hooks/useIdleLogout';

export function MainLayout() {
  const navigate = useNavigate();
  const { t } = useTranslation('nav');
  const location = useLocation();
  const drawer = useRef<HTMLDialogElement>(null);
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = () => { drawer.current?.close(); setCompact(mq.matches); };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  useEffect(() => { drawer.current?.close(); }, [location.key]);
  const { user, updateUser } = useAuthContext();
  const [ready, setReady] = useState(false);

  // Auto-logout after N minutes of inactivity — value comes from the
  // SESSION_IDLE_TIMEOUT_MINUTES system setting, surfaced via /auth/me.
  useIdleLogout((user as any)?.sessionIdleTimeoutMinutes);

  // Load collapsed state from localStorage or default to false
  const [isCollapsed, setIsCollapsed] = useState(() => {
    const saved = localStorage.getItem('sidebarCollapsed');
    return saved ? JSON.parse(saved) : false;
  });

  // On every app load refresh the stored user (incl. permissions) from /auth/me
  useEffect(() => {
    const user = getCurrentUser();
    if (!user) {
      clearTokens();
      navigate('/login', { replace: true });
      return;
    }
    authApi.me()
      .then((freshUser) => updateUser(freshUser))
      .catch(() => {
        // Keep stale data if /auth/me fails; token refresh errors redirect to login
      })
      .finally(() => setReady(true));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Save collapsed state to localStorage
  useEffect(() => {
    localStorage.setItem('sidebarCollapsed', JSON.stringify(isCollapsed));
  }, [isCollapsed]);

  const toggleSidebar = () => {
    setIsCollapsed(!isCollapsed);
  };

  if (!ready) {
    return (
      <div className="flex h-screen items-center justify-center text-muted-foreground">
        Loading...
      </div>
    );
  }

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      {compact ? (
        <dialog ref={drawer} id="mobile-navigation" aria-label={t('navigationMenu')}
          className="fixed inset-y-0 start-0 m-0 h-dvh max-h-none overflow-visible bg-transparent backdrop:bg-black/45"
          onClick={e => {
            if (e.target === e.currentTarget || (e.target as Element).closest('a[href]')) drawer.current?.close();
          }}>
          <div className="flex h-full"><Sidebar isCollapsed={false} onToggle={() => drawer.current?.close()} /></div>
        </dialog>
      ) : <Sidebar isCollapsed={isCollapsed} onToggle={toggleSidebar} />}
      <div className="flex flex-col flex-1 overflow-hidden">
        <div className="flex shrink-0 bg-card">
          {compact && <button type="button" aria-haspopup="dialog" aria-controls="mobile-navigation"
            aria-label={t('navigationMenu')} onClick={() => drawer.current?.showModal()}
            className="px-3 border-b border-border"><Menu className="size-5" /></button>}
          <Topbar />
        </div>
        <main className="flex-1 overflow-y-auto p-3 md:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}