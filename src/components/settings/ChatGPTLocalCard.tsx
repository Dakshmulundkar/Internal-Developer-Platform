import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle, ExternalLink, Loader2, Unplug, XCircle } from 'lucide-react';
import { api, isApiAvailable } from '../../services/api';
import type { ChatGPTModel, ChatGPTStatus } from '../../services/api';
import { SiOpenai } from 'react-icons/si';

/**
 * Settings card for the local-only "Sign in with ChatGPT" connection.
 *
 * Tokens live in a local file on this machine (managed by the backend) and
 * never touch localStorage or the Aether database. The backend only exposes
 * this flow when CHATGPT_LOCAL_MODE=true and the request is from localhost.
 */
export const ChatGPTLocalCard: React.FC = () => {
  const [status, setStatus] = useState<ChatGPTStatus | null>(null);
  const [models, setModels] = useState<ChatGPTModel[]>([]);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const loadModels = useCallback(async () => {
    try {
      const res = await api.chatgpt.models();
      setModels(res.models || []);
      setSelected(res.selected || res.models?.[0]?.slug || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load ChatGPT models.');
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const res = await api.chatgpt.status();
      setStatus(res);
      if (res.connected) {
        setSelected(res.model || '');
        await loadModels();
      }
    } catch (err) {
      setStatus({ connected: false });
      setError(err instanceof Error ? err.message : 'Could not read ChatGPT connection status.');
    }
  }, [loadModels]);

  useEffect(() => {
    if (!isApiAvailable()) return;
    refreshStatus();
    return stopPolling;
  }, [refreshStatus, stopPolling]);

  const connect = async () => {
    setBusy(true);
    setError(null);
    // Open the popup synchronously so the browser keeps the user-gesture
    // allowance; the authorize URL is fetched right after.
    const popup = window.open('about:blank', 'chatgpt-auth', 'width=520,height=720');
    try {
      const res = await api.chatgpt.start();
      if (popup) {
        popup.location.href = res.authorize_url;
      } else {
        window.location.assign(res.authorize_url);
        return;
      }
      setWaiting(true);
      stopPolling();
      let attempts = 0;
      pollRef.current = window.setInterval(async () => {
        attempts += 1;
        try {
          const latest = await api.chatgpt.status();
          if (latest.connected) {
            stopPolling();
            setWaiting(false);
            setStatus(latest);
            setSelected(latest.model || '');
            await loadModels();
            return;
          }
        } catch {
          // transient; keep polling until the deadline
        }
        if (attempts > 120) {
          stopPolling();
          setWaiting(false);
          setError('ChatGPT sign-in timed out. Try again.');
          return;
        }
        if (popup.closed && attempts > 2) {
          stopPolling();
          setWaiting(false);
          try {
            const finalStatus = await api.chatgpt.status();
            if (finalStatus.connected) {
              setStatus(finalStatus);
              setSelected(finalStatus.model || '');
              await loadModels();
            } else {
              setError('Sign-in window closed before ChatGPT connected. Try again.');
            }
          } catch {
            setError('Sign-in window closed before ChatGPT connected. Try again.');
          }
        }
      }, 2000);
    } catch (err) {
      popup?.close();
      setError(err instanceof Error ? err.message : 'Could not start ChatGPT sign-in.');
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (!window.confirm('Disconnect ChatGPT? AI requests will use the server provider if one is configured.')) return;
    setBusy(true);
    setError(null);
    try {
      await api.chatgpt.disconnect();
      setStatus({ connected: false });
      setModels([]);
      setSelected('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not disconnect ChatGPT.');
    } finally {
      setBusy(false);
    }
  };

  const changeModel = async (slug: string) => {
    setSelected(slug);
    setBusy(true);
    setError(null);
    try {
      await api.chatgpt.setModel(slug);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the ChatGPT model.');
    } finally {
      setBusy(false);
    }
  };

  if (!isApiAvailable()) {
    return (
      <div className="space-y-4">
        <p className="text-[11px] text-zinc-500 leading-relaxed">
          Sign in with your ChatGPT plan to use it for AI analysis and Repo Auto-Fix.
          Tokens stay in a local file on this machine.
        </p>
        <div className="p-4 bg-white/[0.02] border border-white/[0.06] rounded-xl text-[11px] text-zinc-500">
          Available in API mode - connect a backend to use ChatGPT sign-in.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <p className="text-[11px] text-zinc-500 leading-relaxed">
        Sign in with your ChatGPT plan and let Aether IDP use it for incident analysis
        and Repo Auto-Fix. Tokens are stored in a local file on this computer and are
        never sent to the Aether database. This flow only works when the backend runs
        on your own machine (<span className="font-mono text-zinc-300">CHATGPT_LOCAL_MODE=true</span>).
      </p>

      {status === null && (
        <div className="flex items-center gap-2 text-[11px] text-zinc-500">
          <Loader2 size={13} className="animate-spin" /> Checking connection...
        </div>
      )}

      {status?.connected && (
        <div className="space-y-4">
          <div className="flex items-center justify-between p-4 bg-emerald-500/[0.06] rounded-xl border border-emerald-500/20">
            <span className="font-semibold text-zinc-200 text-xs flex items-center gap-2">
              <CheckCircle size={14} className="text-emerald-400" />
              Connected as {status.email || 'your ChatGPT account'}
            </span>
            <button onClick={disconnect} disabled={busy}
              className="text-[11px] text-zinc-400 hover:text-rose-300 border border-white/[0.08] hover:border-rose-500/30 rounded-lg px-3 py-1.5 transition-all flex items-center gap-1.5 disabled:opacity-50">
              <Unplug size={12} /> Disconnect
            </button>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-zinc-400 mb-1.5">Model</label>
            {models.length > 0 ? (
              <select value={selected} onChange={e => changeModel(e.target.value)} disabled={busy}
                className="w-full bg-black/30 border border-white/[0.06] text-zinc-100 focus:border-white/20 focus:outline-none rounded-md py-2.5 px-3 text-xs font-mono disabled:opacity-50">
                {models.map(model => (
                  <option key={model.slug} value={model.slug} className="bg-zinc-900">
                    {model.display_name} ({model.slug})
                  </option>
                ))}
              </select>
            ) : (
              <div className="p-3 bg-white/[0.02] border border-white/[0.06] rounded-md text-[11px] text-zinc-500">
                No models reported yet{selected ? ` - using ${selected}` : ''}.
              </div>
            )}
          </div>
        </div>
      )}

      {status && !status.connected && (
        <div className="space-y-4">
          <button onClick={connect} disabled={busy || waiting}
            className="provider-button">
            {busy || waiting ? <Loader2 size={16} className="animate-spin" /> : <SiOpenai size={20} aria-hidden="true" />}
            Continue with ChatGPT
            {!busy && !waiting && <ExternalLink size={12} />}
          </button>
          {waiting && (
            <p className="text-[11px] text-zinc-500">
              Finish signing in in the popup window. This card updates automatically.
            </p>
          )}
        </div>
      )}

      {error && (
        <p className="text-[11px] text-rose-300 flex items-center gap-2">
          <XCircle size={13} className="shrink-0" /> {error}
        </p>
      )}

      <a href="https://chatgpt.com/" target="_blank" rel="noreferrer"
        className="text-[11px] text-zinc-500 hover:text-zinc-300 flex items-center gap-1.5 transition-colors">
        <ExternalLink size={12} /> Open ChatGPT
      </a>
    </div>
  );
};
