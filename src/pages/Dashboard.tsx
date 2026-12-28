import { useMemo, useState } from 'react';
import {
  Activity, AlertTriangle, ArrowRight, ArrowUpRight, Bell, CheckCircle2,
  ChevronDown, FileDown, FolderGit2, Puzzle, Rocket, ShieldAlert, X,
} from 'lucide-react';
import { usePlatform, type PageType } from '../context/PlatformContext';
import { DeploymentOverview } from '../components/DeploymentOverview';
import { DeploymentTable } from '../components/DeploymentTable';
import { deploymentCsv, deploymentReport } from '../lib/deploymentReport';
import './Dashboard.css';

interface AttentionItem {
  key: string;
  kind: 'deploy' | 'incident' | 'alert';
  rank: number;
  title: string;
  meta: string;
  createdAt: string;
  page: PageType;
  contextIds?: { deploymentId?: string; incidentId?: string };
}

const SEV_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

function age(timestamp: string) {
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(timestamp)) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export function Dashboard() {
  const { deployments, incidents, auditLogs, navigateTo, pluginInstallations, monitoringAlerts, sentryIssues, archivedProjects } = usePlatform();
  const [days, setDays] = useState(30);
  const [newOpen, setNewOpen] = useState(false);
  const [attentionClosed, setAttentionClosed] = useState(false);
  const report = useMemo(() => deploymentReport(deployments, days), [deployments, days]);

  function exportDeployments() {
    const url = URL.createObjectURL(new Blob([deploymentCsv(report.rows)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `aether-deployments-${days}d.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Per-item read state — persisted so opening an item removes it even across
  // page navigation. New arrivals (unknown keys) always show.
  const [readKeys, setReadKeys] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('idp_attention_read') || '[]');
      return Array.isArray(saved) ? saved.filter(k => typeof k === 'string').slice(-50) : [];
    } catch {
      return [];
    }
  });

  const { open, firing, failed, queue } = useMemo(() => {
    const archived = new Set(archivedProjects.map(p => p.id));
    const failed = report.rows.filter(d => d.status === 'failed' && !archived.has(d.projectId));
    const open = incidents.filter(i => i.status !== 'resolved' && !archived.has(i.projectId));
    const firing = monitoringAlerts.filter(a => a.status === 'firing' && !archived.has(a.projectId || ''));
    /* Severity-ordered attention queue — failed deploys first, then incidents, then alerts */
    const items: AttentionItem[] = [
      ...failed.map(d => ({
        key: `deploy-${d.id}`, kind: 'deploy' as const, rank: 0,
        title: `${d.projectName} ${d.version} failed`,
        meta: `${d.branch} · ${d.errorMessage || 'build failed'}`,
        createdAt: d.createdAt, page: 'deployment-details' as PageType,
        contextIds: { deploymentId: d.id },
      })),
      ...open.map(i => ({
        key: `incident-${i.id}`, kind: 'incident' as const,
        rank: 1 + (SEV_RANK[i.severity] ?? 4),
        title: i.title,
        meta: `${i.severity} · ${i.projectName}`,
        createdAt: i.createdAt, page: 'incidents' as PageType,
        contextIds: { incidentId: i.id },
      })),
      ...firing.map(a => ({
        key: `alert-${a.id}`, kind: 'alert' as const, rank: 10,
        title: a.title,
        meta: `${a.source} · ${a.severity}`,
        createdAt: a.firedAt, page: 'monitoring' as PageType,
        contextIds: undefined,
      })),
    ];
    items.sort((a, b) => a.rank - b.rank || +new Date(b.createdAt) - +new Date(a.createdAt));

    return { open, firing, failed, queue: items };
  }, [report, incidents, monitoringAlerts, archivedProjects]);

  const visibleQueue = queue.filter(item => !readKeys.includes(item.key)).slice(0, 8);
  const markItemRead = (key: string) => {
    setReadKeys(prev => {
      if (prev.includes(key)) return prev;
      const next = [...prev, key].slice(-50);
      try {
        localStorage.setItem('idp_attention_read', JSON.stringify(next));
      } catch { /* ignore */ }
      return next;
    });
  };

  const sourceCount = new Set(firing.map(item => item.source)).size;
  const critical = open.filter(i => i.severity === 'critical').length;
  const metrics = [
    { label: 'Deploy success', value: report.successRate == null ? 'N/A' : report.successRate + '%',
      note: report.breakdown[0].value + ' successful', period: `Last ${days} days`, color: report.successRate ? 'good' : '',
      icon: Rocket, page: 'deployments' },
    { label: 'Failed deploys', value: failed.length,
      note: report.rows.length ? `${Math.round(100 * failed.length / report.rows.length)}% failed` : 'No builds',
      period: `Last ${days} days`, color: failed.length ? 'bad' : '', icon: AlertTriangle, page: 'deployments' },
    { label: 'Open incidents', value: open.length, note: critical + ' critical',
      period: 'Current', color: critical ? 'bad' : '', icon: ShieldAlert, page: 'incidents' },
    { label: 'Firing alerts', value: firing.length,
      note: sourceCount === 1 ? '1 source' : sourceCount + ' sources',
      period: 'Current', color: firing.length ? 'warn' : '', icon: Bell, page: 'monitoring' },
  ] as const;

  return (
    <div className="dashboard">
      <div className="dash-toolbar">
        <div className="dash-range" role="group" aria-label="Deployment period">
          {[7, 30, 90].map(value => (
            <button key={value} aria-pressed={value === days} onClick={() => setDays(value)}>
              {value} Days
            </button>
          ))}
        </div>
        <div className="dash-actions">
          <button className="workspace-button" disabled={!report.rows.length}
            onClick={exportDeployments} title="Export deployments for this period as CSV" aria-label="Export deployments">
            <FileDown size={16} /><span>Export</span>
          </button>
          <div className="new-menu" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setNewOpen(false); }}
            onKeyDown={e => { if (e.key === 'Escape') { setNewOpen(false); e.currentTarget.querySelector('button')?.focus(); } }}>
            <button aria-expanded={newOpen} onClick={() => setNewOpen(!newOpen)}>New <ChevronDown size={15} /></button>
            {newOpen && <div className="workspace-popover">
              <button onClick={() => navigateTo('create-project')}><FolderGit2 size={16} />New project</button>
              <button onClick={() => navigateTo('integrations')}><Puzzle size={16} />Add integration</button>
            </div>}
          </div>
        </div>
      </div>

      <div className="metric-grid">
        {metrics.map(({ label, value, icon: Icon, note, color, page, period }) => (
          <button className="dash-panel dash-metric" key={label} onClick={() => navigateTo(page)}>
            <Icon size={18} />
            <span>{label}</span>
            <strong>{value}</strong>
            <small><span className={color}>{note}</span><span>{period}</span></small>
          </button>
        ))}
      </div>

      <DeploymentOverview report={report} />
      <DeploymentTable key={days} rows={report.rows} />

      {!attentionClosed && (visibleQueue.length > 0 || !queue.length) && (
        <section className="dash-panel">
          <div className="dash-title">
            <h3>{queue.length ? <><AlertTriangle size={17} /> Needs attention</> : <><CheckCircle2 size={17} className="good" /> All clear</>}</h3>
            <button onClick={() => setAttentionClosed(true)} aria-label="Dismiss attention panel"><X size={16} /></button>
          </div>
          {!visibleQueue.length && <p className="dash-row">
            No failed deployments in this period, open incidents or firing alerts.
          </p>}
          {visibleQueue.map(item => (
            <button key={item.key} className="dash-row" onClick={() => {
              markItemRead(item.key);
              navigateTo(item.page, item.contextIds);
            }}>
              {item.kind === 'deploy' ? <AlertTriangle size={16} className="bad" /> :
                item.kind === 'incident' ? <ShieldAlert size={16} className="warn" /> : <Activity size={16} />}
              <span className="min-w-0 flex-1">
                <strong className="block truncate">{item.title}</strong>
                <small className="block truncate">{item.meta}</small>
              </span>
              <small>{age(item.createdAt)}</small>
              <ArrowUpRight size={15} />
            </button>
          ))}
        </section>
      )}

      <div className="dash-operations">
        <section className="dash-panel">
          <div className="dash-title">
            <h3>Service snapshot</h3>
            <button onClick={() => navigateTo('monitoring')}>Monitoring <ArrowRight size={15} /></button>
          </div>
          {['Grafana', 'Sentry', 'Datadog'].map(name => {
            const source = name.toLowerCase();
            const connected = pluginInstallations.some(p => p.status === 'connected' && p.pluginId.replace(/^plugin-/, '') === source);
            const alerts = firing.filter(a => a.source === source);
            const count = source === 'sentry' ? sentryIssues.filter(i => i.status === 'unresolved').length : alerts.length;
            const newIssues = sentryIssues.filter(i => Date.parse(i.firstSeen) >= Date.now() - 86400000).length;
            const note = source === 'sentry' ? `${count} unresolved · ${newIssues} new today` : alerts[0]?.value || `${count} firing`;
            return <div className="dash-row" key={source}>
              <strong className="mr-auto">{name}</strong>
              <small>{!connected && !count ? 'Not connected' : note}</small>
              <strong className={count ? 'warn' : ''}>{count}</strong>
            </div>;
          })}
        </section>
        <section className="dash-panel">
          <div className="dash-title">
            <h3>Audit trail</h3>
            <button onClick={() => navigateTo('notifications')}>View all <ArrowRight size={15} /></button>
          </div>
          <div className="max-h-56 overflow-auto">
            {!auditLogs.length && <p className="dash-empty">No activity yet.</p>}
            {auditLogs.slice(0, 20).map(log => (
              <div className="dash-row" key={log.id}>
                <span className="truncate flex-1">{log.action} · {log.details || log.userName}</span>
                <small>{age(log.createdAt)}</small>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
