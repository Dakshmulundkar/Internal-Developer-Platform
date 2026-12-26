import React, { useState, useEffect, useRef } from 'react';
import { isApiAvailable, api, type RenderTarget } from '../services/api';
import { usePlatform } from '../context/PlatformContext';
import { 
  RefreshCw, AlertTriangle, ShieldCheck,
  Clock, MessageSquare
} from 'lucide-react';
import { ActivityFeed } from '../components/ActivityFeed';
import { CommentSection } from '../components/CommentSection';

export const RollbackRecovery: React.FC = () => {
  const { 
    projects, 
    deployments, 
    rollbackOperations, 
    startRollback, 
    activeProjectId, navigateTo, refreshData,
    teamMembers,
    user,
  } = usePlatform();

  const [selectedProjId, setSelectedProjId] = useState<string>(activeProjectId || projects[0]?.id || '');
  const [targetDeployId, setTargetDeployId] = useState<string>('');
  const [apiRollbackId, setApiRollbackId] = useState<string | null>(null);
  const [apiRollbackStatus, setApiRollbackStatus] = useState<string>('idle');
  const [apiAuditLogs, setApiAuditLogs] = useState<string[]>([]);
  const [rollbackError, setRollbackError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const userProjectRole = teamMembers.find(
    (tm) => tm.projectId === (selectedProjId || projects[0]?.id) && tm.userId === user?.id
  )?.role ?? 'admin';
  
  const isRender = projects.find(p => p.id === selectedProjId)?.provider === 'render';
  const [targets, setTargets] = useState<RenderTarget[]>([]);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [revision, reload] = useState(0);
  const busy = requesting || apiRollbackStatus === 'in_progress';

  useEffect(() => {
    if (!selectedProjId && projects[0]) setSelectedProjId(projects[0].id);
  }, [selectedProjId, projects]);
  useEffect(() => {
    let current = true;
    setTargets([]);
    setTargetDeployId('');
    setRollbackError(null);
    if (isRender && isApiAvailable()) {
      setLoadingTargets(true);
      api.rollback.targets(selectedProjId)
        .then(rows => { if (current) setTargets(rows); })
        .catch(err => { if (current) setRollbackError(err.message); })
        .finally(() => { if (current) setLoadingTargets(false); });
    } else setLoadingTargets(false);
    return () => { current = false; };
  }, [selectedProjId, isRender, revision]);

  // Filter successful candidate deployments for this project (status ready)
  const candidateDeploys = isRender ? targets : deployments.filter(
    d => d.projectId === selectedProjId && d.status === 'ready'
  );

  // Rollback logs for the selected project
  const projectRollbacks = rollbackOperations.filter(r => r.projectId === selectedProjId);
  const activeRollback = rollbackOperations.find(r => r.projectId === selectedProjId && (r.status === 'queued' || r.status === 'in_progress'));

  const handleInitiateRollback = async () => {
    if (busy || !selectedProjId || !targetDeployId) return;
    const release = candidateDeploys.find(d => d.id === targetDeployId);
    if (!release) return;
    const label = 'service' in release ? release.service : projects.find(p => p.id === selectedProjId)?.name;
    if (!window.confirm(`Roll back ${label} to ${release.version}? This changes production traffic.`)) return;
    setRollbackError(null);

    if (isApiAvailable()) {
      try {
        setRequesting(true);
        const result = await api.rollback.start(selectedProjId, targetDeployId) as { rollback_id: string; status: string };
        setApiRollbackId(result.rollback_id);
        setApiRollbackStatus('in_progress');
        setApiAuditLogs(['Rollback initiated via API...']);
        setTargetDeployId('');
        // Start polling
        if (pollRef.current) clearInterval(pollRef.current);
        pollRef.current = setInterval(async () => {
          try {
            const op = await api.rollback.get(result.rollback_id) as { status: string; audit_logs?: unknown[] };
            const logs = (op.audit_logs || []).map((l: unknown) => {
              if (typeof l === 'string') return l;
              if (l && typeof l === 'object' && 'step' in l) return (l as { step: string }).step;
              return JSON.stringify(l);
            });
            setApiAuditLogs(logs);
            setApiRollbackStatus(op.status);
            if (op.status === 'success' || op.status === 'failed') {
              void refreshData();
              reload(n => n + 1);
              if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
            }
          } catch { /* transient poll failure; next tick retries */ }
        }, 3000);
        return;
      } catch (err) {
        setRollbackError(err instanceof Error ? err.message : 'Rollback failed on the server. Please try again.');
        return;
      } finally {
        setRequesting(false);
      }
    }

    startRollback(selectedProjId, targetDeployId);
    setTargetDeployId('');
  };

  // Cleanup poll on unmount
  useEffect(() => {
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, []);

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'success': return 'text-emerald-400 font-bold';
      case 'failed': return 'text-red-400 font-bold';
      default: return 'text-blue-400 font-bold animate-pulse';
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Rollback Trigger panel */}
        <div className="portal-panel p-5 lg:col-span-2 space-y-4">
          <h3 className="text-sm font-semibold text-white mb-2">Restore a deployment</h3>

          {/* Warning banner */}
          <div className="bg-amber-500/5 border border-amber-500/20 p-4 rounded-lg flex items-start gap-2.5 text-xs text-amber-400">
            <AlertTriangle className="text-amber-400 shrink-0 mt-0.5" size={16} />
            <div>
              <span className="font-semibold text-white block mb-0.5">This changes production traffic</span>
              <p className="leading-relaxed text-zinc-400">
                Review the service and release before switching production traffic.
              </p>
            </div>
          </div>

          <div className="space-y-4">
            {/* Project Select */}
            <div>
              <label className="block text-xs font-semibold text-zinc-400 mb-1">Service</label>
              <select
                value={selectedProjId}
                onChange={(e) => {
                  setApiRollbackId(null);
                  setSelectedProjId(e.target.value);
                  setTargetDeployId('');
                }}
                disabled={!!activeRollback || busy}
                className="w-full bg-black/30 border border-white/[0.06] text-zinc-100 focus:outline-none focus:border-white/20 rounded-md p-2.5 text-xs font-mono"
              >
                {projects.map(p => (
                  <option key={p.id} value={p.id}>{p.name} ({p.provider})</option>
                ))}
              </select>
            </div>

            {/* Target Stable Deployments select */}
            {isRender && (
              <div className="space-y-2 text-xs text-zinc-400">
                <p>Choose a previous release for one Render service. Render checks build retention when you confirm. Database changes are separate.</p>
                <button disabled={busy || loadingTargets} onClick={() => reload(n => n + 1)} className="portal-secondary px-2 py-1">Refresh releases</button>
                <button onClick={() => navigateTo('integrations')} className="ml-2 underline">Integrations</button>
              </div>
            )}
            {loadingTargets ? <p role="status">Loading Render releases…</p> : candidateDeploys.length === 0 ? (
              <div className="p-4 bg-white/[0.02] border border-white/[0.06] text-zinc-500 rounded text-center text-xs">
                {isRender ? 'No previous Render releases available for this selection.' : 'This service has no successful deployments to restore.'}
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold text-zinc-400 mb-1">Stable version</label>
                <select
                  value={targetDeployId}
                  onChange={(e) => setTargetDeployId(e.target.value)}
                  disabled={!!activeRollback || busy}
                  className="w-full bg-black/30 border border-white/[0.06] text-zinc-100 focus:outline-none focus:border-white/20 rounded-md p-2.5 text-xs font-mono"
                >
                  <option value="">Choose a successful deployment</option>
                  {candidateDeploys.map(d => (
                    <option key={d.id} value={d.id}>
                      {'service' in d ? d.service + ' · ' : ''}{d.version} · {new Date(d.createdAt).toLocaleString()} · {d.commitMessage.slice(0, 35)}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Action Trigger button */}
            {rollbackError && (
              <div className="bg-red-500/10 border border-red-500/20 text-red-400 text-xs rounded-lg p-3 flex items-center gap-2">
                <AlertTriangle size={14} />
                {rollbackError}
              </div>
            )}

            {targetDeployId && (
              <div className="pt-2">
                {userProjectRole === 'viewer' ? (
                  <button
                    disabled
                    title="Requires admin role"
                    className="bg-white text-black opacity-50 cursor-not-allowed font-medium py-2.5 px-4 rounded-lg text-xs flex items-center gap-1.5 font-mono"
                  >
                    <RefreshCw size={14} />
                    Roll back production
                  </button>
                ) : (
                  <button
                    onClick={handleInitiateRollback}
                    disabled={!!activeRollback || busy}
                    className="portal-primary disabled:opacity-50 font-medium py-2.5 px-4 rounded-lg text-xs transition-all flex items-center gap-1.5 font-mono"
                  >
                    <RefreshCw size={14} />
                    Roll back production
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Live progress and audit logger */}
        <div className="portal-panel p-5 space-y-4">
          <h4 className="text-xs font-semibold text-zinc-100 uppercase tracking-wider">Recovery status</h4>
          
          {(apiRollbackId || activeRollback) ? (
            <div className="space-y-4">
              <div className="flex justify-between items-center text-xs">
                <span className="text-zinc-400">Status:</span>
                <span className={`uppercase font-mono text-[10px] ${getStatusColor(apiRollbackId ? apiRollbackStatus : activeRollback!.status)}`}>
                  {(apiRollbackId ? apiRollbackStatus : activeRollback!.status).replace('_', ' ')}
                </span>
              </div>

              <div className="space-y-2 max-h-56 overflow-y-auto bg-black/20 p-4 rounded-lg border border-white/[0.06] font-mono text-[10px] text-zinc-400 leading-relaxed">
                {(apiRollbackId ? apiAuditLogs : activeRollback!.auditLogs).map((log, idx) => (
                  <div key={idx} className="flex gap-2">
                    <span className="text-zinc-500">▶</span>
                    <span>{log}</span>
                  </div>
                ))}
              </div>

              <div className="flex items-center gap-2 text-[10px] text-zinc-500 bg-white/[0.02] p-2.5 rounded border border-white/[0.06] leading-relaxed">
                <Clock size={14} className="shrink-0 text-zinc-600" />
                <span>Status is confirmed by the deployment provider.</span>
              </div>
            </div>
          ) : (
            <div className="p-8 text-center text-zinc-600 border border-white/[0.06] rounded-lg bg-white/[0.01]">
              <ShieldCheck size={28} className="text-zinc-700 mx-auto mb-2" />
              <p className="text-xs text-zinc-300 font-semibold">No rollback in progress</p>
              <p className="text-[10px] text-zinc-500 mt-1">Choose a service and a version to restore.</p>
            </div>
          )}
        </div>
      </div>

      {/* Rollback audits timeline */}
      <div className="portal-panel p-5">
        <h4 className="text-xs font-semibold text-zinc-100 uppercase tracking-wider mb-4">Rollback history</h4>
        
        <div className="space-y-3">
          {projectRollbacks.length === 0 ? (
            <p className="text-xs text-zinc-600 italic font-mono">No rollbacks recorded for this project.</p>
          ) : (
            projectRollbacks.map(rb => (
              <div key={rb.id} className="p-4 bg-white/[0.02] rounded-lg border border-white/[0.06] text-xs">
                <div className="flex flex-col md:flex-row justify-between md:items-center gap-2 border-b border-white/[0.06] pb-2 mb-2 font-mono">
                  <div className="flex gap-2 flex-wrap items-center">
                    <span className="bg-white/5 text-zinc-300 border border-white/[0.06] px-2 py-0.5 rounded text-[10px] font-bold">
                      {rb.projectName}
                    </span>
                    <span className="text-[10px] text-zinc-400">
                      Redirected to <b className="text-zinc-200">{rb.targetVersion}</b>
                    </span>
                  </div>
                  <span className={`text-[10px] uppercase font-bold ${getStatusColor(rb.status)}`}>
                    {rb.status}
                  </span>
                </div>

                <div className="space-y-1.5 text-zinc-500 font-mono text-[10px]">
                  <div>• Initiated: {new Date(rb.createdAt).toLocaleString()} by Administrator</div>
                  {rb.completedAt && <div>• Completed: {new Date(rb.completedAt).toLocaleString()}</div>}
                  <div className="text-zinc-600 text-[9px] mt-1 pl-2">
                    Logs: {rb.auditLogs[rb.auditLogs.length - 1]}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Collaboration: activity feed + comments for the latest rollback */}
      {(() => {
        const latestRollback = projectRollbacks[0] || activeRollback;
        if (!latestRollback) return null;
        return (
          <div className="portal-panel p-5 space-y-4">
            <h4 className="text-xs font-semibold text-zinc-100 uppercase tracking-wider flex items-center gap-2">
              <MessageSquare size={14} className="text-zinc-500" />
              Collaboration on Rollback
            </h4>
            <ActivityFeed entityType="rollback" entityId={latestRollback.id} limit={15} />
            <CommentSection entityType="rollback" entityId={latestRollback.id} />
          </div>
        );
      })()}
    </div>
  );
};
