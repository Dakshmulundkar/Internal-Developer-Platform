import { useState } from 'react';
import {
  ArrowRight, Calendar, ChevronLeft, ChevronRight, Clock, FolderGit2,
  GitBranch, Layers, ListFilter, Search, Tag, CircleDot,
} from 'lucide-react';
import type { Deployment } from '../types/platform';
import { usePlatform } from '../context/PlatformContext';

const pageSize = 6;
const statusLabels = {
  ready: 'Ready', failed: 'Failed', building: 'Building',
  queued: 'Queued', canceled: 'Canceled', rolled_back: 'Rolled back',
};

export function DeploymentTable({ rows }: { rows: Deployment[] }) {
  const { navigateTo } = usePlatform();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [provider, setProvider] = useState('');
  const [page, setPage] = useState(0);

  const term = query.trim().toLowerCase();
  const filtered = rows.filter(d => (!status || status === d.status) && (!provider || provider === d.provider) &&
    [d.projectName, d.version, d.branch, d.commitHash].some(field => field?.toLowerCase().includes(term)));
  const lastPage = Math.max(0, Math.ceil(filtered.length / pageSize) - 1);
  const current = Math.min(page, lastPage);

  return (
    <section className="dash-panel deployment-list">
      <div className="dash-title">
        <h3>Recent deployments <span>{filtered.length}</span></h3>
        <button onClick={() => navigateTo('deployments')}>View all <ArrowRight size={15} /></button>
      </div>
      <div className="deploy-filters">
        <label>
          <Search size={15} />
          <input type="search" placeholder="Search deployments…" aria-label="Search deployments" value={query}
            onChange={e => { setQuery(e.target.value); setPage(0); }} />
        </label>
        <label>
          <Layers size={14} />
          <select aria-label="Filter by provider" value={provider} onChange={e => { setProvider(e.target.value); setPage(0); }}>
            <option value="">Provider</option>
            {[...new Set(rows.map(d => d.provider))].map(p => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <label>
          <ListFilter size={15} />
          <select aria-label="Filter by status" value={status} onChange={e => { setStatus(e.target.value); setPage(0); }}>
            <option value="">Status</option>
            {Object.entries(statusLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        {lastPage > 0 && <div className="deploy-pages">
          {current + 1} / {lastPage + 1}
          <button disabled={!current} aria-label="Previous deployments" onClick={() => setPage(current - 1)}><ChevronLeft size={15} /></button>
          <button disabled={current === lastPage} aria-label="Next deployments" onClick={() => setPage(current + 1)}><ChevronRight size={15} /></button>
        </div>}
      </div>
      {!filtered.length ? (
        <p className="dash-empty">{rows.length ? 'No deployments match those filters.' : 'No deployments in this period.'}</p>
      ) : (
        <div className="overflow-x-auto">
          <table aria-label="Recent deployments">
            <thead><tr>
              <th><span><FolderGit2 />Project</span></th>
              <th><span><Tag />Version</span></th>
              <th><span><GitBranch />Branch</span></th>
              <th><span><CircleDot />Status</span></th>
              <th><span><Clock />Duration</span></th>
              <th><span><Calendar />Deployed</span></th>
              <th><span><Layers />Provider</span></th>
            </tr></thead>
            <tbody>
              {filtered.slice(current * pageSize, (current + 1) * pageSize).map(d => {
                const open = () => navigateTo('deployment-details', { deploymentId: d.id });
                return <tr key={d.id} onClick={open}>
                  <td><button onClick={event => { event.stopPropagation(); open(); }} title={d.projectName}>
                    {d.projectName || 'Unnamed project'}
                  </button></td>
                  <td title={d.version}>{d.version}</td>
                  <td title={d.branch}>{d.branch}</td>
                  <td><span className={`deploy-tag ${d.status}`}>{statusLabels[d.status] || d.status}</span></td>
                  <td>{d.durationMs > 0 ? (d.durationMs / 1000).toFixed(1) + 's' : '–'}</td>
                  <td title={new Date(d.createdAt).toLocaleString()}>{new Date(d.createdAt).toLocaleString(undefined,
                    { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                  <td><span className={`deploy-tag ${d.provider}`}>{d.provider}</span></td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
