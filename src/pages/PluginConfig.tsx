import { PluginIcon } from '../components/PluginIcon';
import { repositoryLabel } from '../lib/registration';
import { BsMicrosoft } from 'react-icons/bs';
import { SiSlack } from 'react-icons/si';
import React, { useState, useEffect } from 'react';
import { usePlatform } from '../context/PlatformContext';
import { credentialLink, credentialName, setup } from '../services/pluginSetup';
import { apiUrl } from '../services/endpoints';
import { pluginDefinitions } from '../data/seedData';
import { isApiAvailable, api } from '../services/api';
import {
  ArrowLeft, Save, RefreshCw, Trash2, AlertCircle, CheckCircle,
  Eye, EyeOff, Link, Shield, Clock, Info, Send
} from 'lucide-react';

export const PluginConfig: React.FC = () => {
  const { pluginInstallations, activePluginId, updatePluginConfig, uninstallPlugin, navigateTo, projects, user } = usePlatform();

  const installation = pluginInstallations.find(p => p.id === activePluginId);
  const definition = installation ? pluginDefinitions.find(d => d.id === installation.pluginId) : null;

  // Installations belong to the signed-in account. Scope projects separately.
  const isAdmin = Boolean(user?.id);



  const [apiKey, setApiKey] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const copyCredentialName = async () => {
    try {
      await navigator.clipboard.writeText(credentialName(id));
      setCopyStatus('Name copied');
    } catch {
      setCopyStatus('Select the suggested name to copy it manually.');
    }
  };
  const [baseUrl, setBaseUrl] = useState(installation?.baseUrl || '');
  const [projectSelector, setProjectSelector] = useState(installation?.projectSelector || '');
  const [extraFields, setExtraFields] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries((installation?.configData as Record<string, unknown>) || {})
        .map(([k, v]) => [k, String(v ?? '')]),
    ),
  );
  const [showKey, setShowKey] = useState(false);
  const [selectedProjects, setSelectedProjects] = useState<string[]>(installation?.enabledForProjects || []);
  const [testState, setTestState] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
  const [testMessage, setTestMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [notifyState, setNotifyState] = useState<'idle' | 'sending' | 'success' | 'error'>('idle');
  const [notifyMsg, setNotifyMsg] = useState('');
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  useEffect(() => {
    if (installation) {
      setCopyStatus('');
      setApiKey('');
      setShowKey(false);
      setBaseUrl(installation.baseUrl || '');
      setProjectSelector(installation.projectSelector || '');
      setSelectedProjects(installation.enabledForProjects || []);
      setExtraFields(
        Object.fromEntries(
          Object.entries((installation.configData as Record<string, unknown>) || {})
            .map(([k, v]) => [k, String(v ?? '')]),
        ),
      );
    }
  }, [installation?.id]);

  useEffect(() => {
    setTestState('idle');
    setSaveError(null);
  }, [apiKey, extraFields, projectSelector, baseUrl, selectedProjects]);

  if (!installation || !definition) {
    return (
      <div className="text-center p-8 portal-panel">
        <h3 className="text-sm font-semibold text-white mb-2">No plugin selected</h3>
        <button onClick={() => navigateTo('integrations')}
          className="portal-primary font-medium py-1.5 px-3 rounded text-xs">
          Back to Integrations
        </button>
      </div>
    );
  }

  const id = definition.id.replace(/^plugin-/, '');
  const guide = setup[id];
  const destination = credentialLink(id, baseUrl, extraFields.org);
  const hosting = ['render','vercel','netlify'].includes(id);
  const eligible = projects.filter(p => p.ownerId === user?.id && (!hosting || p.provider === id));
  const privateFields = ['app_key', 'kubeconfig', 'webhook_url', 'service_account_json'];
  const webhook = guide?.webhook ? apiUrl('/webhooks/' + guide.webhook) : '';
  const working = saving || testState === 'testing';
  const missing = (): string => {
    if (guide?.key && !guide.key.includes('optional') && !apiKey.trim() && !installation.apiKeyHint) return 'Enter your ' + guide.key + '.';
    if (guide?.url && id !== 'gitlab' && !baseUrl.trim()) return 'Enter the HTTPS server URL.';
    if (guide?.selector && id !== 'render' && !projectSelector.trim()) return 'Enter the ' + guide.selector + '.';
    const field = definition.configFields?.find(f => guide?.required?.includes(f.key)
      && !extraFields[f.key]?.trim() && !installation.configuredSecrets?.includes(f.key));
    return field ? 'Complete the ' + field.label + ' field.' : '';
  };

  const handleTestConnection = async () => {
    setSaveError(null);
    if (missing()) { setSaveError(missing()); return; }
    setTestState('testing');
    try {
      const result = await api.plugins.test({
        id: installation.id,
        plugin_id: installation.pluginId,
        api_key: apiKey || undefined,
        base_url: baseUrl.trim(),
        project_selector: projectSelector.trim(),
        config_data: extraFields,
      });
      setTestMessage(result.message);
      setTestState(result.success ? 'success' : 'error');
    } catch (err) {
      setTestMessage(err instanceof Error ? err.message : 'Connection failed.');
      setTestState('error');
    }
  };

  const handleSave = async () => {
    setSaveError(null);
    if (missing()) { setSaveError(missing()); return; }
    setSaving(true);
    try {
      await updatePluginConfig(installation.id, {
        baseUrl: baseUrl.trim(),
        projectSelector: projectSelector.trim(),
        enabledForProjects: eligible.filter(p => selectedProjects.includes(p.id)).map(p => p.id),
        ...(Object.keys(extraFields).length > 0 ? { configData: extraFields } : {}),
        apiKey: apiKey.trim() || undefined,
      });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save configuration.');
      return;
    } finally {
      setSaving(false);
    }
    setApiKey('');
    setExtraFields(prev => Object.fromEntries(Object.entries(prev).filter(([key]) => !privateFields.includes(key))));
    setSaveSuccess(true);
    const t = setTimeout(() => setSaveSuccess(false), 3000);
    // Note: cleanup not critical here since the component typically stays mounted
    // but we store it for correctness
    return () => clearTimeout(t);
  };

  const toggleProject = (pid: string) => {
    setSelectedProjects(prev =>
      prev.includes(pid) ? prev.filter(p => p !== pid) : [...prev, pid]
    );
  };

  const statusColors: Record<string, string> = {
    connected: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20',
    error: 'text-red-400 bg-red-500/10 border-red-500/20',
    syncing: 'text-amber-400 bg-amber-500/10 border-amber-500/20',
    disconnected: 'text-zinc-500 bg-white/5 border-white/[0.06]',
  };

  return (
    <div className="max-w-3xl mx-auto space-y-4 min-w-0 plugin-settings">
      {/* Back */}
      <button onClick={() => navigateTo('integrations')}
        className="flex items-center gap-2 text-sm font-semibold text-zinc-300 hover:text-white transition-colors">
        <ArrowLeft size={16} />
        Back to Integrations
      </button>

      {/* Header card */}
      <div className="portal-panel p-5 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-4">
          <div className="portal-icon">
            <PluginIcon id={definition.id} label={definition.iconLabel} size={24} />
          </div>
          <div>
            <h2 className="text-base font-semibold text-white">{definition.name}</h2>
            <p className="text-xs text-zinc-400 mt-0.5">{definition.provider} · {definition.category.replace('_', ' ')}</p>
            <div className="mt-2 flex items-center gap-2 flex-wrap">
              <span className={`text-[10px] font-semibold font-mono px-2 py-0.5 rounded-full border ${statusColors[installation.status] || statusColors.disconnected}`}>
                {installation.status.toUpperCase()}
              </span>
              {installation.lastSyncAt && (
                <span className="text-[10px] text-zinc-600 flex items-center gap-1 font-mono">
                  <Clock size={10} />
                  Last sync: {new Date(installation.lastSyncAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </span>
              )}
            </div>
          </div>
        </div>
        <button onClick={() => setConfirmRemove(true)}
          className="text-xs text-red-400 hover:text-red-300 border border-red-500/20 hover:border-red-500/30 px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-all">
          <Trash2 size={12} />
          Remove
        </button>
      </div>

      {/* Auth / credentials */}
      <div className="portal-panel p-5 space-y-4">
        <h3 className="text-xs font-semibold text-zinc-100 uppercase tracking-wider border-b border-white/[0.06] pb-2 flex items-center gap-2">
          <Shield size={14} className="text-zinc-500" />
          Authentication Credentials
        </h3>

        <section aria-label="Connection guide" className="min-w-0 space-y-3 text-xs leading-relaxed text-zinc-400 [overflow-wrap:anywhere]">
          <p>{guide?.help}</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-zinc-200 underline underline-offset-4">
            {guide?.link && destination && !(guide.instancePath && baseUrl.trim()) && <a href={destination} target="_blank" rel="noopener noreferrer">
              {guide.linkLabel ?? `Create ${definition.name} ${guide.credential}`} ↗
            </a>}
            {id === 'datadog' && <a href="https://app.datadoghq.com/organization-settings/application-keys" target="_blank" rel="noopener noreferrer">Open application keys ↗</a>}
            {guide?.guideUrl && <a href={guide.guideUrl} target="_blank" rel="noopener noreferrer">Setup guide ↗</a>}
          </div>
          <div>
            <h4 className="font-semibold text-zinc-200">Required permissions</h4>
            <ul className="mt-1 space-y-1">
              {definition.requiredPermissions.map(permission => (
                <li key={permission} className="flex items-start gap-2">
                  <Shield size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 select-text">{permission}</span>
                </li>
              ))}
            </ul>
            {guide?.additionalAccess && <p className="mt-2"><strong className="text-zinc-300">Additional access</strong> · {guide.additionalAccess}</p>}
          </div>
          {guide?.credential && <div className="flex flex-wrap items-center gap-2">
            <code className="text-zinc-200 select-all">{credentialName(id)}</code>
            <button type="button" className="portal-secondary px-3 py-2" onClick={copyCredentialName}>Copy {guide.credential} name</button>
            <span role="status">{copyStatus}</span>
          </div>}
        </section>
        <fieldset disabled={working} onChange={() => setSaveSuccess(false)} className="space-y-3 text-xs min-w-0">
          {guide?.key && <div>
            <label htmlFor="plugin-key" className="block font-semibold text-zinc-400 mb-1.5">
              {guide.key}
            </label>
            <div className="relative">
              <input
                id="plugin-key" autoComplete="off" type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={e => setApiKey(e.target.value)}
                placeholder={installation.apiKeyHint || `Enter ${guide.key}`}
                className="w-full bg-black/30 border border-white/[0.06] text-zinc-100 placeholder-zinc-600 focus:border-white/20 focus:outline-none rounded-md py-2.5 pl-4 pr-10 text-xs font-mono"
              />
              <button type="button" aria-label={showKey ? 'Hide credential' : 'Show credential'} onClick={() => setShowKey(!showKey)}
                className="absolute inset-y-0 right-0 w-10 grid place-items-center text-zinc-500 hover:text-zinc-300">
                {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
            {installation.apiKeyHint && (
              <p className="text-[10px] text-zinc-600 mt-1 font-mono">Current key: {installation.apiKeyHint}</p>
            )}
            <p className="text-[10px] text-zinc-600 mt-1 flex items-center gap-1">
              <Info size={10} />
              Leave a saved credential blank to keep it.
            </p>
          </div>}

          {guide?.url && (
            <div>
              <label className="block font-semibold text-zinc-400 mb-1.5">Base URL <span className="text-zinc-600">{id === 'gitlab' ? '(optional)' : '(required)'}</span></label>
              <div className="relative">
                <Link className="absolute left-3 top-2.5 text-zinc-600" size={14} />
                <input type="url" value={baseUrl} onChange={e => setBaseUrl(e.target.value)}
                  placeholder={guide.url}
                  className="w-full bg-black/30 border border-white/[0.06] text-zinc-100 placeholder-zinc-600 focus:border-white/20 focus:outline-none rounded-md py-2.5 pl-10 pr-4 text-xs font-mono" />
              </div>
              {guide.instancePath && baseUrl.trim() && (
                destination
                  ? <a href={destination} target="_blank" rel="noopener noreferrer" className="inline-block mt-2 text-zinc-200 underline">{guide.linkLabel} ↗</a>
                  : <p className="mt-1 text-zinc-400">Enter the HTTPS server URL without credentials, query parameters or a fragment.</p>
              )}
            </div>
          )}

          {guide?.selector && <div>
            <label className="block font-semibold text-zinc-400 mb-1.5">{guide.selector}</label>
            <input type="text" value={projectSelector} onChange={e => setProjectSelector(e.target.value)}
              placeholder={id === 'render' ? 'Auto-detect by repository and branch' : guide.selector}
              className="w-full bg-black/30 border border-white/[0.06] text-zinc-100 placeholder-zinc-600 focus:border-white/20 focus:outline-none rounded-md py-2.5 px-4 text-xs font-mono" />
          </div>}

          {(definition.configFields || []).map(field => (
            <div key={field.key}>
              <label className="block font-semibold text-zinc-400 mb-1.5">{field.label} {guide?.required?.includes(field.key) && <span className="text-zinc-500">· required</span>}</label>
              {field.textarea ? (
                <textarea rows={4} value={extraFields[field.key] || ''}
                  onChange={e => setExtraFields(prev => ({ ...prev, [field.key]: e.target.value }))}
                  placeholder={installation.configuredSecrets?.includes(field.key) ? 'Saved · leave blank to keep' : field.placeholder || ''}
                  spellCheck={false}
                  className="w-full bg-black/30 border border-white/[0.06] text-zinc-100 placeholder-zinc-600 focus:border-white/20 focus:outline-none rounded-md py-2.5 px-4 text-xs font-mono resize-y" />
              ) : (
                <input autoComplete="off" type={field.secret || privateFields.includes(field.key) ? 'password' : 'text'}
                  value={extraFields[field.key] || ''}
                  onChange={e => setExtraFields(prev => ({ ...prev, [field.key]: e.target.value }))}
                  placeholder={installation.configuredSecrets?.includes(field.key) ? 'Saved · leave blank to keep' : field.placeholder || ''}
                  className="w-full bg-black/30 border border-white/[0.06] text-zinc-100 placeholder-zinc-600 focus:border-white/20 focus:outline-none rounded-md py-2.5 px-4 text-xs font-mono" />
              )}
              {field.help && <p className="text-[10px] text-zinc-600 mt-1">{field.help}</p>}
              {field.key === 'org' && id.startsWith('azure-') && destination && (
                <a href={destination} target="_blank" rel="noopener noreferrer" className="inline-block mt-2 text-zinc-200 underline">{guide.linkLabel} ↗</a>
              )}
            </div>
          ))}
        </fieldset>

        {/* Test connection */}
        <div className="pt-3 border-t border-white/[0.06]">
          <div className="flex items-center gap-2 flex-wrap">
            <button disabled={working} onClick={handleTestConnection}
              className="flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-200 border border-white/[0.06] hover:border-white/10 px-3 py-1.5 rounded-lg transition-all">
              <RefreshCw size={12} className={testState === 'testing' ? 'animate-spin' : ''} />
              {testState === 'testing' ? 'Testing...' : 'Test Connection'}
            </button>
            {installation.oauthAvailable && (installation.pluginId === 'plugin-slack' || installation.pluginId === 'plugin-msteams') && (
              <button
                onClick={async () => {
                  setOauthBusy(true);
                  try {
                    const provider = installation.pluginId === 'plugin-slack' ? 'slack' : 'teams';
                    const { url } = await api.plugins.oauthStart(provider, installation.id);
                    window.location.href = url;
                  } catch (err) {
                    setSaveError(err instanceof Error ? err.message : 'Provider sign-in is unavailable.');
                    setOauthBusy(false);
                  }
                }}
                disabled={oauthBusy}
                className="portal-secondary">
                {installation.pluginId === 'plugin-slack'
                  ? <SiSlack size={16} aria-hidden="true" />
                  : <BsMicrosoft size={16} aria-hidden="true" />}
                {oauthBusy ? 'Opening…' : installation.pluginId === 'plugin-slack' ? 'Connect with Slack' : 'Connect with Microsoft'}
              </button>
            )}
          </div>
          {testState === 'success' && (
            <div className="mt-2 flex items-center gap-2 text-[11px] text-emerald-400 font-mono">
              <CheckCircle size={12} />
              {testMessage} Save to apply these settings.
            </div>
          )}
          {testState === 'error' && (
            <div className="mt-2 flex items-center gap-2 text-[11px] text-red-400 font-mono">
              <AlertCircle size={12} />
              {testMessage || 'Connection failed. Check the credentials.'}
            </div>
          )}
          {definition.category === 'collaboration' && (
            <div className="mt-2">
              <button
                onClick={async () => {
                  setNotifyState('sending');
                  setNotifyMsg('');
                  try {
                    const result = await api.plugins.notify(
                      installation.id,
                      'Test notification from Aether IDP',
                      `If you received this, ${definition.name} delivery works.`,
                    );
                    setNotifyState(result.success ? 'success' : 'error');
                    setNotifyMsg(result.message);
                  } catch (err) {
                    setNotifyState('error');
                    setNotifyMsg(err instanceof Error ? err.message : 'Send failed.');
                  }
                }}
                disabled={notifyState === 'sending'}
                className="flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-200 border border-white/[0.06] hover:border-white/10 px-3 py-1.5 rounded-lg transition-all disabled:opacity-50">
                <Send size={12} className={notifyState === 'sending' ? 'animate-pulse' : ''} />
                {notifyState === 'sending' ? 'Sending…' : 'Send test notification'}
              </button>
              {notifyState === 'success' && (
                <div className="mt-2 flex items-center gap-2 text-[11px] text-emerald-400 font-mono">
                  <CheckCircle size={12} /> {notifyMsg || 'Delivered.'}
                </div>
              )}
              {notifyState === 'error' && (
                <div className="mt-2 flex items-center gap-2 text-[11px] text-red-400 font-mono">
                  <AlertCircle size={12} /> {notifyMsg || 'Delivery failed.'}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {webhook && (
        <div className="portal-panel p-5 text-xs space-y-2">
          <h3 className="font-semibold text-zinc-200">Inbound webhook</h3>
          <code className="block break-all select-all">{webhook}</code>
          <p className="text-zinc-400">Optional. Configure webhook signing with your Aether administrator before enabling delivery.</p>
        </div>
      )}

      {/* Enabled projects */}
      <div className="portal-panel p-5 space-y-3">
        <h3 className="text-xs font-semibold text-zinc-100 uppercase tracking-wider border-b border-white/[0.06] pb-2">
          Enabled for Projects
        </h3>
        <div className="space-y-2">
          {hosting && <p className="text-xs text-zinc-400">Save your token first, then import an existing deployment. For projects you already own, select a matching repository and branch below.</p>}
          {hosting && (saveSuccess || installation.status === 'connected') &&
            <button className="portal-secondary" onClick={() => navigateTo('create-project')}>Register or import a service</button>}
          {eligible.map(p => (
            <label key={p.id} className="flex items-center gap-3 p-2.5 rounded-lg hover:bg-white/[0.02] cursor-pointer transition-all">
              <input type="checkbox" disabled={working} checked={selectedProjects.includes(p.id)}
                onChange={() => toggleProject(p.id)}
                className="w-4 h-4 shrink-0 bg-black/30 border-white/[0.06] rounded" />
              <div className="text-xs">
                <span className="font-semibold text-zinc-200">{p.name}</span>
                <span className="text-zinc-400 font-mono block mt-1">{repositoryLabel(p)}</span>
              </div>
            </label>
          ))}
        </div>
      </div>

      {/* Recent events */}
      {installation.recentEvents && installation.recentEvents.length > 0 && (
        <div className="portal-panel p-5 space-y-3">
          <h3 className="text-xs font-semibold text-zinc-100 uppercase tracking-wider border-b border-white/[0.06] pb-2">
            Recent Plugin Events
          </h3>
          <div className="space-y-2">
            {installation.recentEvents.map((ev, i) => (
              <div key={i} className="flex items-start gap-2.5 text-xs p-2.5 bg-white/[0.02] rounded border border-white/[0.06]">
                <span className={`w-1.5 h-1.5 rounded-full mt-1 shrink-0 ${
                  ev.type === 'success' ? 'bg-emerald-500' :
                  ev.type === 'error' ? 'bg-red-500' : 'bg-zinc-400'
                }`}></span>
                <div className="flex-1">
                  <span className="text-zinc-300">{ev.message}</span>
                  <span className="ml-2 text-[10px] text-zinc-600 font-mono">
                    {new Date(ev.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {saveError && <p role="alert" className="text-sm text-red-400">{saveError}</p>}
      {saveSuccess && <p role="status" className="text-sm text-emerald-400">{isApiAvailable() ? 'Connection verified and saved.' : 'Demo settings updated.'}</p>}

      {/* Save button */}
      <div className="flex justify-end items-center gap-3">
        {!isAdmin && (
          <span className="text-[10px] text-amber-400 font-mono bg-amber-500/10 border border-amber-500/20 px-2.5 py-1.5 rounded">
            Read-only — admin access required to save changes
          </span>
        )}
        {isAdmin && (
          <button disabled={working} onClick={handleSave}
            className="portal-primary font-medium py-2 px-6 rounded-lg text-xs transition-all flex items-center gap-1.5">
            <Save size={14} />
            {saving ? 'Verifying…' : 'Verify & save'}
          </button>
        )}
      </div>

      {/* Confirm remove modal */}
      {confirmRemove && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-dark-950 border border-white/[0.06] rounded-2xl p-6 max-w-sm w-full shadow-2xl space-y-4 glass">
            <div className="flex items-center gap-3 text-red-400">
              <Trash2 size={20} />
              <h3 className="font-semibold text-sm text-white">Remove {definition.name}?</h3>
            </div>
            <p className="text-xs text-zinc-400 leading-relaxed">
              This will disconnect the plugin, deregister all webhooks, and delete stored credentials. You will need to reinstall and reconfigure to reconnect.
            </p>
            <div className="flex justify-end gap-3 pt-2 border-t border-white/[0.06]">
              <button onClick={() => setConfirmRemove(false)}
                className="px-3 py-1.5 rounded portal-secondary text-zinc-300 text-xs font-medium">Cancel</button>
              <button onClick={() => { uninstallPlugin(installation.id); navigateTo('integrations'); }}
                className="px-3 py-1.5 rounded bg-red-500/10 text-red-400 border border-red-500/20 hover:bg-red-500/20 text-xs font-medium">Remove Plugin</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
