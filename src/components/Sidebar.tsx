import { AccountAvatar } from './AccountAvatar';
import { useState } from 'react';
import {
  LayoutDashboard, FolderGit2, Rocket, AlertOctagon, RefreshCw, Bell, Terminal,
  Activity, Zap, CalendarClock, ChevronDown, ChevronsUpDown, ChevronRight,
  Puzzle, Settings, Bot, X, type LucideIcon,
} from 'lucide-react';
import { usePlatform, type PageType } from '../context/PlatformContext';

type Entry = { id: PageType; label: string; icon: LucideIcon };

const groups: { title: string; entries: Entry[] }[] = [
  { title: 'Main Menu', entries: [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'projects', label: 'Projects', icon: FolderGit2 },
    { id: 'deployments', label: 'Deployments', icon: Rocket },
    { id: 'monitoring', label: 'Monitoring', icon: Activity },
    { id: 'incidents', label: 'Incidents', icon: AlertOctagon },
    { id: 'rollback-recovery', label: 'Rollback & Recovery', icon: RefreshCw },
    { id: 'automation', label: 'Pipelines', icon: Zap },
    { id: 'scheduled-tasks', label: 'Scheduled Tasks', icon: CalendarClock },
    { id: 'notifications', label: 'Notifications', icon: Bell },
  ] },
  { title: 'General', entries: [
    { id: 'settings', label: 'Settings', icon: Settings },
    { id: 'integrations', label: 'Integrations', icon: Puzzle },
    { id: 'ai-assistant', label: 'AI Assistant', icon: Bot },
  ] },
];

const parentPage: Partial<Record<PageType, PageType>> = {
  'create-project': 'projects', 'project-details': 'projects',
  'deployment-details': 'deployments', 'plugin-config': 'integrations',
};

export function Sidebar({ onClose }: { onClose?: () => void }) {
  const { currentPage, navigateTo, incidents, notifications, monitoringAlerts, pluginInstallations, user, archivedProjects } = usePlatform();
  const archived = new Set(archivedProjects.map(p => p.id));
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const active = parentPage[currentPage] ?? currentPage;
  const counts: Partial<Record<PageType, number>> = {
    incidents: incidents.filter(i => i.status !== 'resolved' && !archived.has(i.projectId)).length,
    monitoring: monitoringAlerts.filter(a => a.status === 'firing' && !archived.has(a.projectId || '')).length,
    notifications: notifications.filter(n => !n.read).length,
  };
  const connected = pluginInstallations.filter(p => p.status === 'connected').length;

  function go(page: PageType, settingsCard?: string) {
    navigateTo(page, { settingsCard });
    onClose?.();
  }

  return (
    <aside className="workspace-nav">
      <div className="workspace-brand">
        <Terminal size={26} strokeWidth={2.8} />
        Aether <span>IDP</span>
        {onClose && <button className="ml-auto p-2" onClick={onClose} aria-label="Close navigation"><X size={18} /></button>}
      </div>
      <div className="nav-scroll">
        <nav aria-label="Main navigation">
          {groups.map(({ title, entries }) => {
            const hidden = collapsed.includes(title);
            return (
              <div key={title}>
                <button className="nav-section" aria-expanded={!hidden}
                  onClick={() => setCollapsed(hidden ? collapsed.filter(v => v !== title) : [...collapsed, title])}>
                  {title} <ChevronDown size={14} className={hidden ? '-rotate-90' : ''} />
                </button>
                {!hidden && entries.map(({ id, label, icon: Icon }) => (
                  <button key={id} className="nav-link" onClick={() => go(id)}
                    aria-current={active === id ? 'page' : undefined}>
                    <Icon size={17} /> {label}
                    {!!counts[id] && <span className={`nav-count ${id}`}>{counts[id]}</span>}
                  </button>
                ))}
              </div>
            );
          })}
        </nav>

        <button className="nav-summary" onClick={() => go('integrations')}>
          <Puzzle size={20} />
          <strong>Integrations</strong>
          <progress value={connected} max={pluginInstallations.length || 1} aria-label="Connected integrations" />
          <span>{pluginInstallations.length ? `${connected} of ${pluginInstallations.length} connected` : 'Connect your first provider'}</span>
          <span>Manage integrations <ChevronRight size={14} /></span>
        </button>
      </div>
      {user && (
        <button className="nav-account" onClick={() => go('settings', 'account')} title="Account settings">
          <AccountAvatar name={user.name} url={user.avatarUrl} />
          <span className="min-w-0 flex-1">
            <strong className="block truncate">{user.name}</strong>
            <span className="block truncate">{user.email || user.role}</span>
          </span>
          <ChevronsUpDown size={15} />
        </button>
      )}
    </aside>
  );
}
