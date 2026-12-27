import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, Link2, Share2, X } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { invites, type ProjectLink } from '../services/projectLinks';
import './ProjectInvites.css';

const key = 'aether.pendingInvite';
function capture() {
  const match = /^#join=([\w-]{43})$/.exec(location.hash);
  if (match) {
    sessionStorage.setItem(key, match[1]);
    history.replaceState(null, '', location.pathname + location.search);
  }
  return sessionStorage.getItem(key);
}
// Capture before the sign-in redirect. The fragment never reaches the web server.
capture();

function Panel({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="project-invite" aria-label={title} onCancel={close}>
    <header><h3>{title}</h3><button aria-label="Close" onClick={close}><X size={18}/></button></header>
    {children}
  </dialog>;
}

export function InviteLinks({ projectId, name, close }: {projectId: string; name: string; close: () => void}) {
  const [uses, setUses] = useState<1 | 25>(1);
  const [role, setRole] = useState<'viewer' | 'developer'>('viewer');
  const [links, setLinks] = useState<ProjectLink[]>([]);
  const [created, setCreated] = useState<{url: string; id: string}>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let current = true;
    invites.links(projectId).then(rows => { if (current) setLinks(rows); })
      .catch(() => { if (current) setError('Could not load active links.'); });
    return () => { current = false; };
  }, [projectId, created]);
  async function change(id?: string) {
    setBusy(true); setError(''); setCopied(false);
    try {
      if (id) {
        await invites.revoke(projectId, id);
        setLinks(rows => rows.filter(r => r.id !== id));
        if (created?.id === id) setCreated(undefined);
      } else {
        const row = await invites.createLink(projectId, role, uses);
        setCreated({ id: row.id, url: location.origin + '/#join=' + row.token });
        setLinks(rows => [row, ...rows]);
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not update invitations.'); }
    finally { setBusy(false); }
  }
  async function share(native: boolean) {
    if (!created) return;
    try {
      if (native) await navigator.share({title: 'Join ' + name, url: created.url});
      else { await navigator.clipboard.writeText(created.url); setCopied(true); }
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError('Select the link and copy it manually.');
    }
  }
  return <Panel title="Invite by link" close={close}>
    <p>Access to <strong>{name}</strong> only. Anyone with the link can sign in and join for the next 7 days.</p>
    {!created ? <>
      <div className="invite-options">
        {([1,25] as const).map(n => <button key={n} disabled={busy} aria-pressed={uses === n} onClick={() => setUses(n)}>
          {n === 1 ? 'One person' : 'Invite a team'}<small>{n === 1 ? 'Single use' : 'Up to 25 people'}</small>
        </button>)}
      </div>
      <label>Project role<select value={role} disabled={busy} onChange={e => setRole(e.target.value as typeof role)}>
        <option value="viewer">Viewer</option><option value="developer">Developer</option>
      </select></label>
      <p>{role === 'viewer' ? 'Can view the project and leave comments.' : 'Can also run builds and manage incidents. Share only with trusted teammates.'}</p>
      <button className="portal-primary" disabled={busy} onClick={() => change()}><Link2 size={16}/>Generate link</button>
    </> : <>
      <p>{role === 'viewer' ? 'Viewer' : 'Developer'} · {uses === 1 ? 'Single use' : 'Up to 25 people'}. Copy before closing.</p>
      <input readOnly aria-label="Invitation link" value={created.url} onFocus={e => e.target.select()}/>
      <div className="invite-options">
        <button className="portal-primary" onClick={() => share(false)}>{copied ? <Check size={16}/> : <Copy size={16}/>}{copied ? 'Copied' : 'Copy link'}</button>
        {typeof navigator.share === 'function' && <button className="portal-secondary" onClick={() => share(true)}><Share2 size={16}/>Share</button>}
      </div>
      <button onClick={() => setCreated(undefined)}>Create another link</button>
    </>}
    {error && <p role="alert">{error}</p>}
    {!!links.length && <section><strong>Active links</strong>{links.map(row => <div key={row.id}>
      <span>{row.role} · {row.uses}/{row.max_uses} joined<small>Expires {new Date(row.expires_at).toLocaleString()}</small></span>
      <button disabled={busy} onClick={() => change(row.id)}>Revoke</button>
    </div>)}</section>}
  </Panel>;
}

export function JoinProject() {
  const { user, refreshData, navigateTo } = usePlatform();
  const [token, setToken] = useState(capture);
  const [info, setInfo] = useState<Awaited<ReturnType<typeof invites.preview>>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const read = () => setToken(capture());
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  useEffect(() => {
    let current = true;
    setInfo(undefined); setError('');
    if (token && user) invites.preview(token).then(r => { if (current) setInfo(r); })
      .catch(e => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [token, user?.id]);
  if (!token || !user) return null;
  function close() { sessionStorage.removeItem(key); setToken(null); }
  async function join() {
    if (!info || !token || busy) return;
    setBusy(true);
    try {
      if (!info.member) await invites.join(token);
      await refreshData();
      close();
      navigateTo('project-details', {projectId: info.project_id});
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to join project.'); }
    finally { setBusy(false); }
  }
  return <Panel title="Project invitation" close={close}>
    {error ? <p role="alert">{error}</p> : info ? <>
      <strong>{info.name}</strong>
      <p>{info.member ? 'You already have access to this project.' : 'Join this project only as a ' + info.role + ' with ' + user.email + '?'}</p>
      <button className="portal-primary" disabled={busy} onClick={join}>{info.member ? 'Open project' : 'Join project'}</button>
    </> : <p>Checking invitation…</p>}
    <button onClick={close} disabled={busy}>Dismiss</button>
  </Panel>;
}
