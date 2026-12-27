import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, ChevronRight, AlertCircle as CircleAlert, GitBranch, Loader2, Lock, Pencil, Plus, RefreshCw, Search } from 'lucide-react';
import { SiGithub, SiNetlify, SiRender, SiVercel } from 'react-icons/si';
import { usePlatform } from '../context/PlatformContext';
import { api, type RegistrationOptions, type RegistrationReview, type RepositoryInfo, type ServiceConnection, type ServiceDraft, type ServiceHost } from '../services/api';
import { apiUrl } from '../services/endpoints';
import { duplicateProject, normalizeRepository, suggestEnvironment } from '../lib/registration';
import './CreateProjectWizard.css';

const hosts = {
  render: { title: 'Render', icon: SiRender }, vercel: { title: 'Vercel', icon: SiVercel },
  netlify: { title: 'Netlify', icon: SiNetlify },
};
const providers = Object.keys(hosts) as ServiceHost[];
const steps = ['Source', 'Configure', 'Review'];
const blank: ServiceDraft = { name: '', description: '', branch: '', repo: '', environment: 'production', services: [], provider: 'render' };
const message = (error: unknown) => error instanceof Error && !error.message.startsWith('[')
  ? error.message : 'Check your details and try again.';

export function CreateProjectWizard() {
  const { navigateTo, projects, createProject } = usePlatform();
  const [step, setStep] = useState(0);
  const [importing, setImporting] = useState(false);
  const [options, setOptions] = useState<RegistrationOptions>();
  const [page, setPage] = useState(1);
  const [moreRepos, setMoreRepos] = useState(false);
  const [lookup, setLookup] = useState('');
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<ServiceDraft>(blank);
  const [repository, setRepository] = useState<RepositoryInfo>();
  const [branchPage, setBranchPage] = useState(1);
  const [catalog, setCatalog] = useState<ServiceConnection[]>([]);
  const [cursor, setCursor] = useState('');
  const [catalogError, setCatalogError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [review, setReview] = useState<RegistrationReview>();
  const [registered, setRegistered] = useState<{id: string; imported: number}>();
  const [retry, setRetry] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const lock = useRef(false);
  const request = useRef(0);
  const { provider, team, services } = draft;
  const host = hosts[provider];
  const connected = options?.connected.includes(provider);
  const duplicate = duplicateProject(projects, draft);
  const keyword = query.trim().toLowerCase();
  const repos = options?.repos.filter(r => r.slug.toLowerCase().includes(keyword)) || [];
  const available = catalog.filter(s => step === 0
    ? (s.name + ' ' + s.repo + ' ' + s.branch).toLowerCase().includes(keyword)
    : s.repo.toLowerCase() === draft.repo.toLowerCase() && (!s.branch || s.branch === draft.branch));
  const loadServices = Boolean(connected && (importing || step === 1) && step < 2);

  function change(fields: Partial<ServiceDraft>) {
    setDraft(prev => ({...prev, ...fields}));
    setError('');
    setReview(undefined);
  }

  async function run(label: string, action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setError('');
    setBusy(label);
    try { await action(); }
    catch (err) { setError(message(err)); }
    finally { lock.current = false; setBusy(''); }
  }

  function loadOptions(next = 1) {
    void run('Loading connections', async () => {
      const data = await api.registration.options(next);
      if (next > 1 && data.githubError) throw new Error(data.githubError);
      if (next === 1) {
        setOptions(data);
        const first = providers.find(key => data.connected.includes(key));
        if (first && !data.connected.includes(provider)) change({ provider: first, services: [], team: undefined });
      } else setOptions(prev => prev && ({...prev, repos: [...prev.repos, ...data.repos]}));
      setPage(next);
      setMoreRepos(data.repos.length === 50);
    });
  }
  useEffect(() => { loadOptions(); }, []);
  useEffect(() => { if (step || registered) heading.current?.focus(); }, [step, registered]);
  useEffect(() => {
    if (error) heading.current?.scrollIntoView({ block: 'start' });
  }, [error]);

  async function loadCatalog(after = '') {
    const version = ++request.current;
    setLoading(true);
    setCatalogError('');
    try {
      const result = await api.registration.services(provider, team || '', after);
      if (request.current !== version) return;
      setCatalog(prev => after ? [...prev, ...result.services] : result.services);
      setCursor(result.next || '');
    } catch (err) {
      if (request.current === version) setCatalogError(message(err));
    } finally {
      if (request.current === version) setLoading(false);
    }
  }
  useEffect(() => {
    setCatalog([]);
    setCursor('');
    setCatalogError('');
    setLoading(false);
    if (loadServices) void loadCatalog();
    return () => { request.current++; };
  }, [provider, team, loadServices, retry]);

  function selectSource(value: string, service?: ServiceConnection) {
    void run('Reading repository', async () => {
      const path = normalizeRepository(value);
      if (!path) throw new Error('Enter a GitHub URL or owner/repository.');
      const info = await api.registration.repository(path, 1, service?.branch);
      const branch = service?.branch || info.default || info.branches[0];
      if (!branch) throw new Error('This repository has no branches yet.');
      if (service?.branch && !info.branches.includes(branch)) {
        throw new Error('The service branch no longer exists in GitHub. Update the hosting settings first.');
      }
      setBranchPage(1);
      const name = service?.name || info.slug.split('/')[1];
      change({ name: name.slice(0, 100), description: info.description.slice(0, 2000),
        repo: info.slug, branch, environment: suggestEnvironment(branch, service?.branch || info.default, name),
        services: service ? [service.id] : [] });
      setRepository({...info, branches: [...new Set([branch, ...info.branches])]});
      setQuery('');
      setStep(1);
    });
  }

  function moreBranches() {
    void run('Reading branches', async () => {
      const info = await api.registration.repository(draft.repo, branchPage + 1);
      setRepository(prev => prev && {...info, branches: [...new Set([...prev.branches, ...info.branches])]});
      setBranchPage(n => n + 1);
    });
  }

  function toggleService(s: ServiceConnection) {
    const ids = services.includes(s.id) ? services.filter(id => id !== s.id)
      : provider === 'render' ? [...services, s.id] : [s.id];
    change({ services: ids });
  }

  function go(next: number) {
    setStep(next);
    setError('');
    setQuery('');
    if (next === 0) change({services: []});
  }

  const providerPicker = <div className="reg-providers">
    {providers.map(key => {
      const {icon: Icon, title} = hosts[key];
      return <button type="button" key={key} aria-pressed={provider === key}
        onClick={() => { if (provider !== key) { setQuery(''); change({provider: key, services: [], team: undefined}); } }}>
        <Icon size={17} /><span>{title}</span>{provider === key && <Check size={14} />}
      </button>;
    })}
  </div>;

  const servicePicker = <>
    {provider === 'vercel' && !!options?.teams.length && <label>Vercel workspace
      <select value={team || ''} onChange={e => change({team: e.target.value || undefined, services: []})}>
        <option value="">Default workspace</option>
        {options.teams.map(t => <option value={t.id} key={t.id}>{t.name}</option>)}
      </select>
    </label>}
    {!connected ? <div className="reg-note">
      <p>Connect {host.title} in Integrations to import deployments.{step === 1 && !importing && ' You can register just the repository now.'}</p>
      <button type="button" className="reg-link" onClick={() => navigateTo('integrations')}>Open Integrations <ArrowRight size={14}/></button>
    </div> : <>
      {step === 0 && <div className="reg-search"><Search size={15}/><input aria-label="Search services" placeholder="Search services or repositories" value={query} onChange={e => setQuery(e.target.value)}/></div>}
      {step === 1 && <p className="reg-caption">{services.length ? services.length + ' selected. ' : ''}{provider === 'render' ? 'Select web and API services on this branch.' : 'Choose a service on this branch.'} Up to 20 recent deployments per service.</p>}
      {!!available.length && <div className="reg-list">
        {available.map(s => <button key={s.id} type="button" aria-pressed={step ? services.includes(s.id) : undefined}
          disabled={step === 1 && services.length >= 10 && !services.includes(s.id)}
          onClick={() => step ? toggleService(s) : selectSource(s.repo, s)}>
          <host.icon size={18}/><span><strong>{s.name}</strong><small>{s.repo} · {s.branch || 'Default branch'} · {s.kind.replace('_', ' ')}</small></span>
          {step === 0 ? <ChevronRight size={16}/> : services.includes(s.id) ? <CheckCircle2 size={18}/> : <Plus size={16}/>}
        </button>)}
      </div>}
      {loading && <p className="reg-caption" role="status">Checking {host.title} services…</p>}
      {catalogError && <div className="reg-note" role="alert">{catalogError} <button type="button" className="reg-link" onClick={() => setRetry(v => v + 1)}>Retry</button></div>}
      {!loading && !available.length && !catalogError && <p className="reg-note">No matching GitHub-backed services found. Check the repository, branch and integration access.</p>}
      {!!cursor && <button type="button" disabled={loading} className="reg-link" onClick={() => void loadCatalog(cursor)}>Load more services</button>}
      {step === 1 && services.length > 0 && <button type="button" className="reg-link" onClick={() => change({services: []})}>Clear selection</button>}
    </>}
  </>;

  function submit() {
    if (step === 0) { if (!importing) selectSource(lookup); return; }
    if (duplicate) return;
    if (step === 1) {
      if (importing && !services.length) { setError('Select a service to import.'); return; }
      void run('Verifying access', async () => {
        setReview(await api.registration.verify(draft));
        setStep(2);
      });
    } else if (step === 2 && review) {
      void run('Registering service', async () => {
        const result = await createProject(draft);
        setRegistered({id: result.project.id, imported: result.imported});
      });
    }
  }

  return <div className="registration">
    <button type="button" disabled={!!busy} className="reg-link" onClick={() => navigateTo('projects')}><ArrowLeft size={15}/> Back to Projects</button>
    {registered ? <div className="portal-panel reg-complete">
      <CheckCircle2 size={30} />
      <h2 ref={heading} tabIndex={-1}>{draft.name} registered</h2>
      <p>{registered.imported ? `Imported ${registered.imported} deployments from ${host.title}.` : 'Your repository is linked.'}</p>
      <button className="portal-primary" onClick={() => navigateTo('project-details', {projectId: registered.id})}>Open project <ArrowRight size={15}/></button>
    </div> : <form className="portal-panel" onSubmit={event => {event.preventDefault(); submit();}}>
      <ol className="reg-progress" aria-label="Registration steps">
        {steps.map((s, i) => <li key={s} aria-current={step === i ? 'step' : undefined}>
          <button disabled={!!busy || i >= step} type="button" onClick={() => go(i)}>
            <span>{i < step ? <Check size={14}/> : i + 1}</span>{s}
          </button>
        </li>)}
      </ol>
      <fieldset disabled={!!busy}>
        <header>
          <h2 tabIndex={-1} ref={heading}>{['Choose a source','Configure your service','Review and register'][step]}</h2>
          <p>{['Start with a GitHub repository or bring in a service that’s already deployed.',
            'Check the details we found and choose what to track.',
            'Registration links the service to Aether. It won’t deploy code or change hosting settings.'][step]}</p>
        </header>
        {error && <div className="reg-error" role="alert"><CircleAlert size={16}/>{error}</div>}
        {step === 0 && <>
          <div className="portal-segments reg-mode">
            <button type="button" aria-pressed={!importing} onClick={() => {setImporting(false); go(0);}}>GitHub repository</button>
            <button type="button" aria-pressed={importing} onClick={() => {setImporting(true); go(0);}}>Existing deployment</button>
          </div>
          {importing ? <>{providerPicker}{servicePicker}</> : <>
            <div><label htmlFor="reg-url">Repository URL or owner/repository</label>
              <div className="reg-lookup"><input id="reg-url" placeholder="Paste a GitHub repository URL" value={lookup} onChange={e => setLookup(e.target.value)} autoComplete="off" />
                <button disabled={!lookup.trim()} className="portal-primary" type="submit">Continue <ArrowRight size={15}/></button></div>
            </div>
            <div className="reg-subhead"><h3><SiGithub size={17}/> GitHub repositories</h3>
              <button type="button" className="reg-link" onClick={() => loadOptions()}><RefreshCw size={13}/> Refresh</button></div>
            {options?.githubError && <p role="alert" className="reg-note">{options.githubError}</p>}
            {options && !options.connected.includes('github') && <div className="reg-note">
              <p>Paste a public repository above, or connect GitHub to browse your repositories and use private ones.</p>
              <button type="button" className="reg-link" onClick={() => navigateTo('integrations')}>Connect GitHub <ArrowRight size={14}/></button>
            </div>}
            {options?.connected.includes('github') && <>
              <div className="reg-search"><Search size={15}/><input aria-label="Search repositories" placeholder="Search connected repositories" value={query} onKeyDown={e => {if (e.key === 'Enter') e.preventDefault();}} onChange={e => setQuery(e.target.value)}/></div>
              {repos.length ? <div className="reg-list">{repos.map(r =>
                <button type="button" key={r.slug} onClick={() => selectSource(r.slug)}>
                  {r.private ? <Lock size={15}/> : <SiGithub size={16}/>}
                  <span><strong>{r.slug}</strong><small><GitBranch size={12}/> {r.branch || 'No default branch'}{r.private && ' · Private'}</small></span><ChevronRight size={16}/>
                </button>)}</div> : <p className="reg-caption">No matching repositories on this page.</p>}
              {moreRepos && <button className="reg-link" type="button" onClick={() => loadOptions(page + 1)}>Load more repositories</button>}
            </>}
          </>}
        </>}
        {step === 1 && repository && <>
          <div className="reg-source"><SiGithub size={18}/><strong>{repository.slug}</strong>
            <button type="button" className="reg-link" onClick={() => go(0)}>Change</button></div>
          <label>Project name<input required maxLength={100} value={draft.name} onChange={e => change({name:e.target.value})}/></label>
          <label>Description <span className="reg-caption"> · Optional</span><textarea rows={2} maxLength={2000} value={draft.description} onChange={e => change({description:e.target.value})}/></label>
          <div className="reg-pair">
            <div><label>Target branch<select required value={draft.branch} onChange={e => change({
              branch:e.target.value, services:[], environment:suggestEnvironment(e.target.value, repository.default, draft.name)
            })}>
              {repository.branches.map(b => <option key={b} value={b}>{b}</option>)}
            </select></label>
            {repository.more && <button type="button" className="reg-link" onClick={moreBranches}>Load more branches</button>}</div>
            <label>Environment <span className="reg-caption"> · Editable</span><select value={draft.environment} onChange={e => change({environment:e.target.value as ServiceDraft['environment']})}>
              <option value="production">Production</option><option value="staging">Staging</option><option value="preview">Preview</option>
            </select></label>
          </div>
          <div className="reg-subhead"><h3>Hosting provider</h3>
            {connected && <button className="reg-link" type="button" onClick={() => setRetry(v => v + 1)}><RefreshCw size={13}/> Refresh</button>}</div>
          {providerPicker}
          {servicePicker}
          <label className="reg-check"><input type="checkbox" checked={!importing && !services.length}
            onChange={e => { setImporting(!e.target.checked); change({services:[]}); }}/>Register repository only, without importing deployments</label>
        </>}
        {step === 2 && review && <>
          <div className="reg-subhead"><h3>{draft.name}</h3>
            <button className="reg-link" type="button" onClick={() => go(1)}><Pencil size={13}/> Edit details</button></div>
          {!!draft.description.trim() && <p className="reg-caption">{draft.description}</p>}
          <dl className="reg-summary">
            <div><dt>Repository</dt><dd>{review.repository}</dd></div>
            <div><dt>Target branch</dt><dd>{draft.branch}</dd></div>
            <div><dt>Environment</dt><dd>{draft.environment}</dd></div>
            <div><dt>Hosting provider</dt><dd>{host.title}</dd></div>
            <div><dt>GitHub permissions</dt><dd className="reg-verified"><CheckCircle2 size={14}/>{review.access} · branch verified</dd></div>
            <div><dt>Provider access</dt><dd className={review.count ? 'reg-verified' : ''}>{review.count ? <><CheckCircle2 size={14}/>Service and deployment reads verified</> : 'Repository only · no provider linked'}</dd></div>
            <div><dt>Webhooks</dt><dd>{review.webhook && review.count ? 'Optional receiver · ' + apiUrl(review.webhook) : 'No webhook will be created'}</dd></div>
            <div><dt>Repository polling</dt><dd>{review.polling ? 'Scheduled after registration' : 'Disabled on this server'}</dd></div>
          </dl>
          {review.count > 0 && <>
            <h3>Import {review.count} deployment{review.count === 1 ? '' : 's'}</h3>
            <div className="reg-list">{review.services.map(s => <div key={s.id}><host.icon size={16}/><span><strong>{s.name}</strong><small>{s.url || s.id}</small></span><b>{s.count}</b></div>)}</div>
            <p className="reg-caption">Aether will enable your existing {host.title} integration for this project. History is checked again when you register.</p>
          </>}
        </>}
        {!!step && duplicate && <div className="reg-error" role="alert"><CircleAlert size={16}/><span>Already registered or using the same name. <button type="button" className="reg-link" onClick={() => navigateTo('project-details', {projectId:duplicate.id})}>Open {duplicate.name}</button></span></div>}
      </fieldset>
      {busy && <div className="reg-working" role="status"><Loader2 className="animate-spin" size={16}/>{busy}…</div>}
      {!!step && <footer>
        <button className="portal-secondary" type="button" disabled={!!busy} onClick={() => go(step-1)}>Back</button>
        <button className="portal-primary" type="submit" disabled={!!busy || !!duplicate || !draft.name.trim() || !draft.branch.trim() || (importing && !services.length)}>
          {step === 1 ? 'Verify & review' : 'Register service'} <ArrowRight size={15}/>
        </button>
      </footer>}
    </form>}
  </div>;
}
