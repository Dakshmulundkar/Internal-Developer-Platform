import { PluginIcon } from '../components/PluginIcon';
import React, { useState } from 'react';
import { usePlatform } from '../context/PlatformContext';
import { pluginDefinitions } from '../data/seedData';
import { setup } from '../services/pluginSetup';
import {
  Puzzle, Search, AlertCircle, RefreshCw,
  Settings, Trash2, Plus, ShieldCheck, Clock
} from 'lucide-react';
import type { PluginCategory, PluginStatus } from '../types/platform';

const CATEGORIES: { id: PluginCategory | 'all'; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'deployment', label: 'Deployment & CI/CD' },
  { id: 'monitoring', label: 'Monitoring & Incidents' },
  { id: 'error_tracking', label: 'Error Tracking' },
  { id: 'source_control', label: 'Source Control' },
  { id: 'collaboration', label: 'Collaboration' },
];

const statusBadge = (status: PluginStatus) => {
  switch (status) {
    case 'connected':
      return <span className="flex items-center gap-1 text-[10px] font-semibold font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full"><span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping"></span>CONNECTED</span>;
    case 'error':
      return <span className="flex items-center gap-1 text-[10px] font-semibold font-mono text-red-400 bg-red-500/10 border border-red-500/20 px-2 py-0.5 rounded-full"><span className="w-1.5 h-1.5 rounded-full bg-red-500"></span>ERROR</span>;
    case 'syncing':
      return <span className="flex items-center gap-1 text-[10px] font-semibold font-mono text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-full"><span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span>SYNCING</span>;
    case 'disconnected':
      return <span className="flex items-center gap-1 text-[10px] font-semibold font-mono text-zinc-500 bg-white/5 border border-white/[0.06] px-2 py-0.5 rounded-full"><span className="w-1.5 h-1.5 rounded-full bg-zinc-500"></span>DISCONNECTED</span>;
    default:
      return <span className="text-[10px] font-mono text-zinc-600 border border-white/[0.06] px-2 py-0.5 rounded-full">NOT INSTALLED</span>;
  }
};

export const Integrations: React.FC = () => {
  const { pluginInstallations, installPlugin, uninstallPlugin, navigateTo, user } = usePlatform();
  const [tab, setTab] = useState<'all' | 'installed'>('all');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<PluginCategory | 'all'>('all');
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [installError, setInstallError] = useState('');

  // Installations belong to the signed-in account. Scope projects separately.
  const isAdmin = Boolean(user?.id);



  const handleInstall = async (pluginId: string) => {
    if (installingId) return;
    // Open on the click itself so browsers keep the user gesture during setup.
    const guide = setup[pluginId.replace(/^plugin-/, '')];
    if (guide?.link) window.open(guide.link, '_blank', 'noopener,noreferrer');
    setInstallingId(pluginId);
    setInstallError('');
    try {
      const id = await installPlugin(pluginId);
      if (id) navigateTo('plugin-config', { pluginId: id });
    } catch (error) {
      setInstallError(error instanceof Error ? error.message : 'Installation failed. Please retry.');
    } finally {
      setInstallingId(null);
    }
  };

  const handleRemove = (installationId: string) => {
    uninstallPlugin(installationId);
    setConfirmRemoveId(null);
  };

  const installations = new Map<string, (typeof pluginInstallations)[number]>();
  for (const plugin of pluginInstallations) {
    if (!installations.has(plugin.pluginId)) installations.set(plugin.pluginId, plugin);
  }
  const query = search.toLowerCase();

  const filteredDefs = pluginDefinitions.filter(def => {
    const matchSearch = def.name.toLowerCase().includes(query) ||
      def.provider.toLowerCase().includes(query) ||
      def.description.toLowerCase().includes(query) ||
      def.requiredPermissions.some(permission => permission.toLowerCase().includes(query));
    const matchCat = categoryFilter === 'all' || def.category === categoryFilter;
    const matchTab = tab === 'all' || installations.has(def.id);
    return matchSearch && matchCat && matchTab;
  });

  const categoryColorMap: Record<PluginCategory, string> = {
    deployment: 'text-blue-400 bg-blue-500/10 border-blue-500/20',
    monitoring: 'text-orange-400 bg-orange-500/10 border-orange-500/20',
    error_tracking: 'text-violet-400 bg-violet-500/10 border-violet-500/20',
    source_control: 'text-zinc-300 bg-white/5 border-white/10',
    collaboration: 'text-cyan-400 bg-cyan-500/10 border-cyan-500/20',
  };

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div className="portal-heading">
        <div>
          <h3 className="text-base font-semibold text-white flex items-center gap-2">
            <Puzzle size={18} className="text-violet-400" />
            Integration catalog
          </h3>
          <p className="text-xs text-zinc-400 mt-1">
            Connect your deployment, monitoring, and collaboration tools.
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs font-mono text-zinc-500 shrink-0">
          <span className="bg-white/[0.03] border border-white/[0.06] px-3 py-1.5 rounded-lg">
            <b className="text-white">{pluginInstallations.length}</b> installed
          </span>
          <span className="bg-white/[0.03] border border-white/[0.06] px-3 py-1.5 rounded-lg">
            <b className="text-white">{pluginInstallations.filter(p => p.status === 'connected').length}</b> connected
          </span>
        </div>
      </div>

      {installError && <p role="alert" className="text-sm text-red-400">{installError}</p>}
      {/* Tabs + search + category filters */}
      <div className="plugin-filters">
        <div className="portal-segments">
          {(['all', 'installed'] as const).map(t => (
            <button key={t} onClick={() => setTab(t)}
              aria-pressed={tab === t}>
              {t === 'all' ? `All Plugins (${pluginDefinitions.length})` : `Installed (${pluginInstallations.length})`}
            </button>
          ))}
        </div>

        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-3 top-2.5 text-zinc-600" size={14} />
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search plugins..."
            className="w-full bg-black/30 border border-white/[0.06] text-zinc-100 placeholder-zinc-600 focus:border-white/20 focus:outline-none rounded-md py-2 pl-9 pr-4 text-xs font-mono" />
        </div>

        <div className="flex flex-wrap gap-2">
          {CATEGORIES.map(cat => (
            <button key={cat.id} aria-pressed={categoryFilter === cat.id} onClick={() => setCategoryFilter(cat.id as PluginCategory | 'all')}
              className={`px-3 py-1.5 rounded-lg text-[10px] font-semibold border transition-all font-mono ${
                categoryFilter === cat.id
                  ? 'border-white/20 bg-white/5 text-zinc-200'
                  : 'border-white/[0.06] text-zinc-600 hover:text-zinc-400 hover:border-white/10'
              }`}>
              {cat.label}
            </button>
          ))}
        </div>
      </div>

      {/* Plugin architecture note */}
      <details className="integration-help text-xs text-zinc-400">
        <summary className="cursor-pointer text-zinc-200 font-medium">How integrations work</summary>
        <p className="mt-2">Plugin adapters receive events from provider APIs and webhooks. Aether converts them to a common format for the dashboard, alerts, incidents, AI analysis, and rollbacks.</p>
      </details>

      {/* Plugin cards grid */}
      {filteredDefs.length === 0 ? (
        <div className="text-center py-12 text-zinc-600 portal-panel">
          <Puzzle size={28} className="mx-auto mb-2 text-zinc-700" />
          <p className="text-sm font-semibold text-white">No plugins matched</p>
          <p className="text-xs mt-1">Try adjusting your filters or search term.</p>
        </div>
      ) : (
        <div className="portal-catalog">
          {filteredDefs.map(def => {
            const installation = installations.get(def.id);
            const isInstalled = !!installation;
            const isInstalling = installingId === def.id;
            const guide = setup[def.id.replace(/^plugin-/, '')];

            return (
              <div key={def.id} className={`plugin-card portal-panel ${
                installation?.status === 'error'
                  ? 'border-red-500/20 hover:border-red-500/30'
                  : isInstalled ? 'border-white/10 hover:border-white/[0.15]' : 'border-white/[0.06] hover:border-white/10'
              }`}>
                {/* Card header */}
                <div className="p-5 flex-1 border-b border-white/[0.06]">
                  <div className="flex items-start justify-between gap-3 mb-3">
                    {/* Icon badge */}
                    <div className="portal-icon">
                      <PluginIcon id={def.id} label={def.iconLabel} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <h4 className="font-semibold text-white text-sm">{def.name}</h4>
                      <p className="text-[10px] text-zinc-600 font-mono mt-0.5">{def.provider}</p>
                    </div>
                    {isInstalled && statusBadge(installation!.status)}
                  </div>
                  <p className="text-xs text-zinc-400 leading-relaxed">{def.description}</p>
                </div>

                {/* Capability tags */}
                <div className="px-5 py-3 flex flex-wrap gap-1.5 border-b border-white/[0.06]">
                  <span className={`text-[9px] font-medium capitalize px-2 py-0.5 rounded border ${categoryColorMap[def.category]}`}>
                    {def.category.replace('_', ' ')}
                  </span>
                  {def.capabilities.slice(0, 3).map(cap => (
                    <span key={cap} className="text-[9px] text-zinc-500 bg-black/20 border border-white/5 px-1.5 py-0.5 rounded">{cap}</span>
                  ))}
                </div>

                {/* Permissions + auth */}
                <div className="px-5 py-3 space-y-1.5 text-[10px] border-b border-white/[0.06]">
                  <div className="flex items-start gap-1.5 text-zinc-400 leading-relaxed">
                    <ShieldCheck size={13} className="shrink-0 mt-0.5" />
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <div className="font-medium text-zinc-300">{guide?.key ?? def.configFields?.[0]?.label ?? 'Credential'}</div>
                      <div>{def.requiredPermissions.join(' · ')}</div>
                    </div>
                  </div>
                  {installation?.lastSyncAt && (
                    <div className="flex items-center gap-1.5 text-zinc-500">
                      <Clock size={11} className="text-zinc-600" />
                      <span>Synced: {new Date(installation.lastSyncAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                  )}
                  {installation?.errorMessage && (
                    <div className="flex items-center gap-1.5 text-red-400 mt-1">
                      <AlertCircle size={11} />
                      <span className="text-[9px]">{installation.errorMessage}</span>
                    </div>
                  )}
                </div>

                {/* Action footer */}
                <div className="px-5 py-3 flex flex-wrap items-center justify-between gap-2">
                  {isInstalled ? (
                    <>
                      {isAdmin ? (
                        <button
                          onClick={() => navigateTo('plugin-config', { pluginId: installation!.id })}
                          className="flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-200 transition-colors"
                        >
                          <Settings size={13} />
                          Configure
                        </button>
                      ) : (
                        <span className="text-[10px] text-zinc-600 font-mono">view only</span>
                      )}
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => navigateTo('plugin-config', { pluginId: installation!.id })}
                          className="text-[10px] font-mono text-zinc-500 hover:text-zinc-300 border border-white/[0.06] hover:border-white/10 px-2 py-1 rounded transition-all flex items-center gap-1"
                        >
                          <RefreshCw size={10} />
                          Test
                        </button>
                        {isAdmin && (
                          <button
                            onClick={() => setConfirmRemoveId(installation!.id)}
                            className="text-[10px] font-mono text-red-400 hover:text-red-300 border border-red-500/20 hover:border-red-500/30 px-2 py-1 rounded transition-all flex items-center gap-1"
                          >
                            <Trash2 size={10} />
                            Remove
                          </button>
                        )}
                      </div>
                    </>
                  ) : (
                    <button
                      onClick={() => handleInstall(def.id)}
                      title={guide?.link ? `Opens ${def.name} setup in a new tab` : undefined}
                      disabled={!!installingId}
                      className="flex items-center gap-1.5 text-xs font-medium portal-primary disabled:opacity-60 px-3 py-1.5 rounded-lg transition-all"
                    >
                      {isInstalling ? <RefreshCw size={12} className="animate-spin" /> : <Plus size={12} />}
                      {isInstalling ? 'Opening…' : 'Connect'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Confirm Remove Modal */}
      {confirmRemoveId && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-dark-950 border border-white/[0.06] rounded-2xl p-6 max-w-sm w-full shadow-2xl space-y-4 glass">
            <div className="flex items-center gap-3 text-red-400">
              <Trash2 size={20} />
              <h3 className="font-semibold text-sm text-white">Remove Plugin</h3>
            </div>
            <p className="text-xs text-zinc-400 leading-relaxed">
              This will disconnect the plugin, deregister webhooks, and remove all stored credentials. This action cannot be undone.
            </p>
            <div className="flex justify-end gap-3 pt-2 border-t border-white/[0.06]">
              <button onClick={() => setConfirmRemoveId(null)}
                className="px-3 py-1.5 rounded portal-secondary text-zinc-300 text-xs font-medium">
                Cancel
              </button>
              <button onClick={() => handleRemove(confirmRemoveId)}
                className="px-3 py-1.5 rounded bg-red-500/10 text-red-400 border border-red-500/20 hover:bg-red-500/20 text-xs font-medium">
                Remove Plugin
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
