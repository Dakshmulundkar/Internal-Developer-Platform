import { useEffect, useRef, useState } from 'react';
import { Archive, History, RotateCcw, Trash2, X } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { api, isApiAvailable } from '../services/api';
import type { Project } from '../types/platform';

export type ProjectAction = 'archive' | 'restore' | 'purge' | 'history';
const labels = { archive: 'Archive project', restore: 'Restore project', purge: 'Delete permanently', history: 'Project history' };
const icons = { archive: Archive, restore: RotateCcw, purge: Trash2, history: History };
const sections = ['incidents', 'alerts', 'deployments', 'rollbacks'] as const;
type Section = typeof sections[number];

function HistoryList({ id }: { id: string }) {
  const [kind, setKind] = useState<Section>('incidents');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<Awaited<ReturnType<typeof api.projects.history>>>();
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    setPage(undefined);
    setError('');
    if (!isApiAvailable()) {
      setError('Connect to the backend to browse saved history.');
      return;
    }
    api.projects.history(id, kind, offset)
      .then(data => { if (current) setPage(data); })
      .catch(() => { if (current) setError('Could not load this history. Close and reopen to retry.'); });
    return () => { current = false; };
  }, [id, kind, offset]);
  return <>
    <div className="flex flex-wrap gap-1" role="group" aria-label="History type">
      {sections.map(key => <button key={key} aria-pressed={kind === key}
        className={`capitalize ${kind === key ? 'portal-primary' : 'portal-secondary'} px-3 py-2`}
        onClick={() => { setKind(key); setOffset(0); }}>{key}</button>)}
    </div>
    {error ? <p role="alert">{error}</p> : !page ? <p role="status">Loading history…</p> :
      !page.items.length ? <p className="text-zinc-400">No {kind} recorded.</p> : <>
      <ul className="max-h-[45dvh] overflow-y-auto divide-y divide-[var(--line)]">
        {page.items.map(row => {
          const done = row.resolved_at || row.completed_at;
          const time = row.fired_at || row.created_at;
          const fixed = kind === 'alerts' && row.status === 'resolved';
          const status = row.ignored_reason ? 'Ignored' : fixed ? 'Fixed' : row.status?.replaceAll('_', ' ');
          return <li className="py-3 space-y-1" key={row.id}>
            <div className="flex justify-between gap-2 items-start">
              <strong className="font-medium">{row.title || row.version || row.target_version || row.commit_hash || row.id}</strong>
              <span className={`shrink-0 capitalize ${['resolved','ready','success','completed'].includes(row.status || '') ? 'text-emerald-400' : 'text-zinc-400'}`}>{status}</span>
            </div>
            <p className="text-zinc-400">{[row.source, row.severity, row.branch, time && new Date(time).toLocaleString()].filter(Boolean).join(' · ')}</p>
            {done && <p className="text-zinc-400">{fixed ? 'Fixed' : row.completed_at ? 'Completed' : 'Resolved'} {new Date(done).toLocaleString()}</p>}
          </li>;
        })}
      </ul>
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <span className="text-zinc-400">{offset + 1}–{offset + page.items.length} of {page.total}</span>
        {page.total > 25 && <div className="flex gap-2">
          <button disabled={!offset} className="portal-secondary px-3 py-2 disabled:opacity-40" onClick={() => setOffset(offset - 25)}>Previous</button>
          <button disabled={offset + page.items.length >= page.total} className="portal-secondary px-3 py-2 disabled:opacity-40" onClick={() => setOffset(offset + 25)}>Next</button>
        </div>}
      </div>
    </>}
  </>;
}

export function ProjectArchive({ project, action, close }: {
  project: Project; action: ProjectAction; close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { changeProjectState } = usePlatform();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const Icon = icons[action];
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  async function confirm() {
    if (action === 'history' || busy) return;
    setBusy(true);
    try {
      await changeProjectState(project, action, action === 'purge' ? name : undefined);
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to change project.');
      setBusy(false);
    }
  }
  return <dialog ref={ref} aria-labelledby="archive-title" onCancel={e => { e.preventDefault(); if (!busy) close(); }}
    className="portal-panel m-auto w-[min(540px,92vw)] max-h-[90dvh] overflow-y-auto p-4 sm:p-6 space-y-4 text-xs text-[var(--ink)] [overflow-wrap:anywhere] backdrop:bg-black/60">
    <div className="flex gap-2 items-center">
      <Icon size={17} className={action === 'purge' ? 'text-red-400' : ''}/>
      <h3 id="archive-title" className="text-base flex-1">{labels[action]}</h3>
      <button onClick={close} disabled={busy} className="p-2" aria-label="Close"><X size={16}/></button>
    </div>
    <p><strong className="select-all">{project.name}</strong> · {project.provider} · {project.branch}</p>
    {action === 'history' ? <HistoryList id={project.id}/> : <>
      {action === 'archive' && <p>Moves this project to Archived and pauses project jobs and monitoring in Aether. Members keep access to the history. Existing invitation links will stop working. Your hosted service keeps running.</p>}
      {action === 'restore' && <p>Returns this project to Active and resumes enabled jobs and monitoring. Previously revoked invitations stay revoked.</p>}
      {action === 'purge' && <>
        <p className="text-red-400">This permanently deletes the project and its history from Aether. You cannot undo it.</p>
        <ul className="list-disc pl-5 space-y-1 text-zinc-300">
          <li>Incidents, timelines, monitoring alerts and resolution records</li>
          <li>Deployments, rollback history, project comments and related discussions</li>
          <li>Team memberships, invitations, automation rules and scheduled tasks</li>
        </ul>
        <p>Audit entries and past notifications remain. Your repository and hosted service are unaffected.</p>
        <label className="block">Type the exact project name to confirm
          <input value={name} onChange={e => setName(e.target.value)} disabled={busy} autoComplete="off" spellCheck={false}
            className="mt-2 block w-full rounded-lg border border-[var(--stroke)] bg-[var(--control)] px-3 py-2 text-base" />
        </label>
      </>}
      {error && <p role="alert" className="text-red-400">{error}</p>}
      <div className="flex justify-end gap-2 flex-wrap">
        <button className="portal-secondary px-3 py-2" disabled={busy} onClick={close}>Cancel</button>
        <button className={`px-3 py-2 rounded-lg font-medium disabled:opacity-40 ${action === 'purge' ? 'bg-red-600 text-white' : 'portal-primary'}`}
          disabled={busy || (action === 'purge' && (!name || name !== project.name))}
          onClick={confirm}>{busy ? 'Saving…' : labels[action]}</button>
      </div>
    </>}
  </dialog>;
}
