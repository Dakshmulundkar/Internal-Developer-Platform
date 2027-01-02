import { sessionId, sessionHeaders, isCookie } from './session';
import { ensureValidSession } from './api';
import { apiUrl } from './endpoints';
import { invalidateReads } from './readCache';

export type ProjectLink = {
  id: string; project_id: string; role: 'viewer' | 'developer'; max_uses: number; uses: number; expires_at: string;
};
type Invitation = { project_id: string; name: string; role: string; member?: boolean };

async function request<T>(path: string, method: string, data?: object): Promise<T> {
  await ensureValidSession();
  const token = sessionId();
  if (!token) throw new Error('Sign in to use project invitations.');
  const response = await fetch(apiUrl('/team/links' + path), {
    method, cache: 'no-store',
    credentials: isCookie(token) ? 'include' : 'omit',
    headers: { ...sessionHeaders(token), 'Content-Type': 'application/json' },
    body: data && JSON.stringify(data),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    throw new Error(typeof result?.detail === 'string' ? result.detail : 'Could not check this invitation. Try again.');
  }
  if (path === '/join') invalidateReads();
  return result;
}

export const invites = {
  links: (id: string) => request<ProjectLink[]>('?project_id=' + encodeURIComponent(id), 'GET'),
  createLink: (project_id: string, role: ProjectLink['role'], max_uses: 1 | 25) =>
    request<ProjectLink & {token: string}>('', 'POST', {project_id, role, max_uses}),
  revoke: (pid: string, id: string) => request('/' + id + '?project_id=' + encodeURIComponent(pid), 'DELETE'),
  preview: (token: string) => request<Invitation>('/preview', 'POST', {token}),
  join: (token: string) => request<Invitation>('/join', 'POST', {token}),
};
