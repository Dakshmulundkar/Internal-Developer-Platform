import { isCookie, sessionId, refreshId, sessionHeaders, saveSession, supportsCookies, unpackSession } from './session';
/**
 * Frontend API service layer
 *
 * All calls are gated by isApiAvailable().
 * When VITE_API_URL is not set, the app runs in demo/mock mode.
 * Browser sessions use HttpOnly cookies when supported.
 */

import { apiUrl } from './endpoints';
import { beginDashboardDetails, invalidateReads, panelPaths, sharedRead } from './readCache';
export { API_BASE } from './endpoints';

// isApiAvailable: true when VITE_USE_API=true (proxy mode) OR VITE_API_URL is set (direct mode)
export const isApiAvailable = (): boolean =>
  Boolean(import.meta.env.VITE_USE_API) || Boolean(import.meta.env.VITE_API_URL);

// ─────────────────────────────────────────────────────────────────────────────
// Silent session refresh
// ─────────────────────────────────────────────────────────────────────────────



let refreshInFlight: Promise<boolean> | null = null;

async function doRefresh(): Promise<boolean> {
  const refreshToken = refreshId();
  const current = sessionId();
  if (!current || !refreshToken) return false;
  try {
    const res = await fetch(apiUrl('/auth/refresh'), {
      method: 'POST', credentials: isCookie(current) ? 'include' : 'omit',
      headers: { 'Content-Type': 'application/json', ...sessionHeaders(current) },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    if (!res.ok) return false;
    const data = unpackSession(await res.json());
    if (sessionId() !== current || !data.access_token) return false;
    saveSession(data.access_token, data.refresh_token);
    return true;
  } catch {
    return false;
  }
}

function tryRefreshToken(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = doRefresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

/** Decode the JWT payload (best effort) to check remaining validity. */
function jwtExpiryMs(): number | null {
  const token = sessionId();
  if (!token) return null;
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (payload && payload.exp) return payload.exp * 1000;
    return null;
  } catch {
    return null;
  }
}

/**
 * Proactively refresh the session if the access token is near/at expiry.
 * Call at app boot so the 1-hour Supabase token never dies mid-session.
 */
export async function ensureValidSession(): Promise<void> {
  const exp = jwtExpiryMs();
  const refreshToken = refreshId();
  if (!exp || !refreshToken) return;
  if (exp - Date.now() < 30_000) {
    await tryRefreshToken();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Core fetch helper
// ─────────────────────────────────────────────────────────────────────────────

async function apiFetch<T = unknown>(path: string, options: RequestInit = {}, fresh = false): Promise<T> {
  if ((options.method ?? 'GET') !== 'GET') {
    invalidateReads();
    try {
      return await send<T>(path, options);
    } finally {
      invalidateReads();
    }
  }
  // Share only equivalent requests. Shared-link GETs count each view and can
  // include private query parameters. OAuth and AI requests have side effects.
  if (Object.keys(options).length || /^\/(share|ai|auth\/chatgpt|plugins\/oauth)(\/|\?|$)/.test(path)) {
    return send<T>(path, options);
  }
  return sharedRead(path, () => send<T>(path, options), fresh);
}

async function send<T>(path: string, options: RequestInit = {}, retried = false): Promise<T> {
  const token = sessionId();

  // For FormData bodies, don't set Content-Type — browser sets the multipart boundary.
  const isFormData = options.body instanceof FormData;

  const headers: Record<string, string> = {
    ...(isFormData || options.body == null ? {} : { 'Content-Type': 'application/json' }),
    ...(options.headers as Record<string, string> | undefined),
  };

  const issuing = ['/auth/login', '/auth/register', '/auth/verify-signup', '/auth/github', '/auth/github/exchange'].includes(path);
  const cookies = issuing ? await supportsCookies() : isCookie(token);
  if (issuing && cookies) headers['X-Aether-Browser'] = '1';
  if (!issuing) Object.assign(headers, sessionHeaders(token));

  const response = await fetch(apiUrl(path), {
    ...options,
    credentials: cookies ? "include" : "omit",
    headers,
  });

  // 401 → try a silent refresh once, then retry the original request.
  if (response.status === 401 && !retried && token && token === sessionId()
      && !['/auth/login', '/auth/register', '/auth/logout'].includes(path)) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      return send<T>(path, options, true);
    }
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => response.statusText);
    let message = errorText;
    try {
      const detail = JSON.parse(errorText).detail;
      if (typeof detail === 'string') message = detail;
    } catch { /* plain text error */ }
    const err = new Error(message || `HTTP ${response.status}`);
    (err as Error & { status: number }).status = response.status;
    throw err;
  }

  // Handle 204 No Content
  if (response.status === 204) {
    return undefined as unknown as T;
  }

  const data = await response.json();
  return (issuing ? unpackSession(data) : data) as T;
}

// ─────────────────────────────────────────────────────────────────────────────
// API namespaces
// ─────────────────────────────────────────────────────────────────────────────

const auth = {
  exchangeGithub: (code: string, verifier: string) =>
    send<{ token: string; email: string; name: string; avatar: string; github: string }>(
      '/auth/github/exchange', { method: 'POST', cache: 'no-store', body: JSON.stringify({ code, verifier }) }, true),
  login: (email: string, password: string) =>
    apiFetch<{ access_token: string; refresh_token: string; user?: { id: string; email: string; name: string; role: string } }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  refresh: (refreshToken: string) =>
    apiFetch<{ access_token: string; refresh_token: string; user?: { id: string; email: string; name: string; role: string } | null }>('/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refresh_token: refreshToken }),
    }),

  loginGithub: (token: string) =>
    apiFetch<{
      access_token: string | null;
      user: { id: string; email: string; name: string; role: string };
      github_username: string;
      avatar_url: string;
    }>('/auth/github', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  githubSetup: (token: string) =>
    apiFetch<{
      github_username: string;
      repos: Array<{
        id: number;
        name: string;
        full_name: string;
        owner: string;
        description: string;
        default_branch: string;
        private: boolean;
        url: string;
        pushed_at: string;
      }>;
      plugin_installed: boolean;
    }>('/auth/github/setup', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  register: (email: string, password: string, name: string) =>
    apiFetch<{ access_token: string | null; refresh_token: string | null }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, name }),
    }),

  resendSignup: (email: string) =>
    send('/auth/resend-signup', { method: 'POST', body: JSON.stringify({ email }) }, true),
  verifySignup: (email: string, code: string) =>
    send<{ access_token: string; refresh_token: string }>('/auth/verify-signup', {
      method: 'POST', body: JSON.stringify({ email, code }),
    }, true),
  forgotPassword: (email: string) =>
    send('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) }, true),
  resetPassword: (email: string, code: string, password: string) =>
    send('/auth/reset-password', { method: 'POST', body: JSON.stringify({ email, code, password }) }, true),

  logout: () =>
    send<{ success: boolean }>('/auth/logout', { method: 'POST', keepalive: true }, true),

  me: () =>
    apiFetch<Record<string, unknown>>('/auth/me'),
};

export type ServiceHost = 'render' | 'vercel' | 'netlify';
export type ServiceConnection = {
  id: string; name: string; repo: string; branch: string; kind: string; url: string; team?: string | null;
};
export type ServiceDraft = {
  name: string; description: string; repo: string; provider: ServiceHost;
  environment: 'production' | 'staging' | 'preview'; branch: string; services: string[]; team?: string;
};
export type RegistrationOptions = {
  connected: string[]; teams: {id: string; name: string}[]; githubError?: string;
  repos: {slug: string; branch: string; private: boolean; description: string}[];
};
export type RepositoryInfo = {
  slug: string; description: string; branches: string[]; default: string; access: string; more: boolean;
};
export type RegistrationReview = {
  repository: string; access: string; count: number; services: (ServiceConnection & {count: number})[];
  latest: {version: string; status: string; date: string}[]; webhook: string | null; polling: boolean;
};
const registration = {
  options: (page = 1) => apiFetch<RegistrationOptions>(`/projects/registration/options?page=${page}`, {}, true),
  repository: (repo: string, page = 1, tracked = '') => {
    const query = new URLSearchParams({ repo, page: String(page), tracked });
    return apiFetch<RepositoryInfo>(`/projects/registration/repository?${query}`, {}, true);
  },
  services: (provider: ServiceHost, team: string, cursor: string) => {
    const query = new URLSearchParams({ provider, cursor });
    if (team) query.set('team', team);
    return apiFetch<{services: ServiceConnection[]; next: string | null}>(`/projects/registration/services?${query}`, {}, true);
  },
  verify: (data: ServiceDraft) => apiFetch<RegistrationReview>('/projects/registration/verify', {
    method: 'POST', body: JSON.stringify(data),
  }),
  register: (data: ServiceDraft) => apiFetch<{project: Record<string, unknown>; imported: number}>('/projects/registration/register', {
    method: 'POST', body: JSON.stringify(data),
  }),
};

const projects = {
  list: () =>
    apiFetch<unknown[]>('/projects'),

  create: (data: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/projects', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  update: (id: string, data: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/projects/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  lifecycle: (id: string, action: 'archive' | 'restore' | 'purge', archivedAt?: string, name?: string) =>
    apiFetch<{ success: true; archived_at: string | null }>(`/projects/${id}/${action}`, {
      method: 'POST',
      body: action === 'archive' ? undefined : JSON.stringify({ archived_at: archivedAt, name }),
    }),

  history: (id: string, kind: 'incidents' | 'alerts' | 'deployments' | 'rollbacks', offset: number) =>
    apiFetch<{ items: Array<Record<string, string | null>>; total: number }>(
      `/projects/${id}/history/${kind}?offset=${offset}`, {}, true),

  pipelineFile: (id: string) =>
    apiFetch<{ path: string; sha: string; size: number; jobs: Record<string, number>; job_count: number; step_count: number; content: string }>(`/projects/${id}/pipeline-file`),
};

const incidents = {
  list: (filters?: { project_id?: string; service_id?: string; severity?: string; status?: string; source?: string }) => {
    const params = new URLSearchParams();
    if (filters?.project_id) params.set('project_id', filters.project_id);
    if (filters?.service_id) params.set('service_id', filters.service_id);
    if (filters?.severity) params.set('severity', filters.severity);
    if (filters?.status) params.set('status', filters.status);
    if (filters?.source) params.set('source', filters.source);
    const qs = params.toString();
    return apiFetch<unknown[]>(`/incidents${qs ? `?${qs}` : ''}`);
  },

  get: (id: string) =>
    apiFetch<Record<string, unknown>>(`/incidents/${id}`),

  resolve: (id: string, reason?: string) =>
    apiFetch<Record<string, unknown>>(`/incidents/${id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  ignore: (id: string, reason?: string) =>
    apiFetch<Record<string, unknown>>(`/incidents/${id}/ignore`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  comment: (id: string, content: string) =>
    apiFetch<Record<string, unknown>>(`/incidents/${id}/comments`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  feedback: (id: string, isReal: boolean, comment?: string) =>
    apiFetch<Record<string, unknown>>(`/incidents/${id}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ is_real: isReal, comment }),
    }),

  remediation: (id: string) =>
    apiFetch<{ steps: { title: string; description: string }[]; cached: boolean; generic: boolean }>(`/incidents/${id}/remediation`, {
      method: 'POST',
    }),

  update: (id: string, data: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/incidents/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
};

const deployments = {
  list: () =>
    apiFetch<unknown[]>('/deployments'),

  sync: (projectId: string) =>
    apiFetch<{ synced: number }>(`/deployments/sync/${projectId}`),

  dispatch: (projectId: string) =>
    apiFetch<{ id: string; pipeline: { path: string; job_count: number; step_count: number } }>(`/deployments/dispatch/${projectId}`, {
      method: 'POST',
    }),
};

export type RenderTarget = { id: string; service: string; version: string; commitHash: string; commitMessage: string; createdAt: string };

const rollback = {
  targets: (projectId: string) =>
    apiFetch<RenderTarget[]>(`/rollback/render/${encodeURIComponent(projectId)}/targets`),
  start: (projectId: string, targetDeploymentId: string) =>
    apiFetch<{ rollback_id: string; status: string }>('/rollback', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, target_deployment_id: targetDeploymentId }),
    }),

  get: (rollbackId: string) =>
    apiFetch<Record<string, unknown>>(`/rollback/${rollbackId}`),
};

const ai = {
  analyze: (context: Record<string, unknown>) =>
    apiFetch<{
      explanation: string;
      confidence: number;
      causes: string[];
      steps: Array<{ title: string; description: string }>;
    }>('/ai/analyze', {
      method: 'POST',
      body: JSON.stringify(context),
    }),

  getAnalysis: (incidentId: string) =>
    apiFetch<{
      explanation: string;
      confidence: number;
      causes: string[];
      steps: Array<{ title: string; description: string }>;
    }>(`/ai/analyze/${incidentId}`),

  chatHistory: (incidentId: string) =>
    apiFetch<{ turns: { role: 'user' | 'assistant'; content: string }[] }>(`/ai/chat/${incidentId}`),
};

const monitoring = {
  getAlerts: (fresh = false) =>
    apiFetch<unknown[]>('/monitoring/alerts', {}, fresh),

  sync: () =>
    apiFetch<{ status: string }>('/monitoring/sync', { method: 'POST' }),

  sentryIssues: () =>
    apiFetch<Array<Record<string, unknown>>>('/monitoring/sentry/issues'),

  probe: (projectId: string, customUrl?: string) =>
    apiFetch<Record<string, unknown>>(`/monitoring/probe/${projectId}${customUrl ? `?custom_url=${encodeURIComponent(customUrl)}` : ''}`, {
      method: 'POST',
    }),

  triggerTest: (projectId: string, testType: string, customUrl?: string) =>
    apiFetch<Record<string, unknown>>('/monitoring/trigger-test', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, test_type: testType, custom_url: customUrl }),
    }),
};

const notifications = {
  list: () =>
    apiFetch<unknown[]>('/notifications'),

  markRead: (id: string) =>
    apiFetch<Record<string, unknown>>(`/notifications/${id}/read`, { method: 'PATCH' }),

  markAllRead: () =>
    apiFetch<{ updated: number }>('/notifications/read-all', { method: 'PATCH' }),
};

const audit = {
  list: (limit?: number, projectId?: string) => {
    const params = new URLSearchParams();
    if (limit !== undefined) params.set('limit', String(limit));
    if (projectId) params.set('project_id', projectId);
    const qs = params.toString();
    return apiFetch<unknown[]>(`/audit${qs ? `?${qs}` : ''}`);
  },
};

const plugins = {
  list: () =>
    apiFetch<unknown[]>('/plugins'),

  update: (installationId: string, data: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/plugins/${installationId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  create: (data: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/plugins', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  test: (data: Record<string, unknown>) =>
    apiFetch<{ success: boolean; message: string }>('/plugins/test', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  remove: (installationId: string) =>
    apiFetch<{ deleted: boolean }>(`/plugins/${installationId}`, { method: 'DELETE' }),

  oauthStart: (provider: 'slack' | 'teams', installationId: string) =>
    apiFetch<{ url: string }>(`/plugins/oauth/${provider}/start?installation_id=${encodeURIComponent(installationId)}`),

  notify: (installationId: string, title: string, message: string) =>
    apiFetch<{ success: boolean; message: string }>(`/plugins/${installationId}/notify`, {
      method: 'POST',
      body: JSON.stringify({ title, message }),
    }),
};

const comments = {
  list: (entityType: string, entityId: string) =>
    apiFetch<unknown[]>(`/comments/${entityType}/${entityId}`),

  add: (entityType: string, entityId: string, content: string) =>
    apiFetch<Record<string, unknown>>(`/comments/${entityType}/${entityId}`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  update: (entityType: string, entityId: string, commentId: string, content: string) =>
    apiFetch<Record<string, unknown>>(`/comments/${entityType}/${entityId}/${commentId}`, {
      method: 'PATCH',
      body: JSON.stringify({ content }),
    }),

  delete: (entityType: string, entityId: string, commentId: string) =>
    apiFetch<{ deleted: boolean }>(`/comments/${entityType}/${entityId}/${commentId}`, {
      method: 'DELETE',
    }),
};

const team = {
  list: (projectId?: string) => {
    const qs = projectId ? `?project_id=${projectId}` : '';
    return apiFetch<unknown[]>(`/team${qs}`);
  },

  add: (data: { project_id: string; email: string; role: string; name?: string }) =>
    apiFetch<Record<string, unknown>>('/team', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateRole: (memberId: string, role: string) =>
    apiFetch<Record<string, unknown>>(`/team/${memberId}`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    }),

  remove: (memberId: string) =>
    apiFetch<{ deleted: boolean }>(`/team/${memberId}`, { method: 'DELETE' }),

  searchUsers: (q: string) =>
    apiFetch<Array<{ id: string; email: string; name: string; avatar_url: string }>>(
      `/team/search?q=${encodeURIComponent(q)}`,
    ),

  /** Return all pending invites for the current user (matched by email + user_id). */
  getPendingInvites: () =>
    apiFetch<Array<{
      id: string;
      project_id: string;
      project_name: string;
      role: string;
      status: string;
      email: string;
      invite_token: string;
      added_at: string;
      invite_expires_at: string | null;
    }>>('/team/invites/pending'),

  /** Accept a pending invite using its token. */
  acceptInvite: (memberId: string, token: string) =>
    apiFetch<Record<string, unknown>>(`/team/${memberId}/accept`, {
      headers: { 'X-Invite-Token': token },
      method: 'POST',
    }),

  /** Decline a pending invite using its token. */
  declineInvite: (memberId: string, token: string) =>
    apiFetch<{ declined: boolean; id: string }>(`/team/${memberId}/decline`, {
      headers: { 'X-Invite-Token': token },
      method: 'POST',
    }),
};

const searchApi = {
  search: (q: string, type: string = 'all', projectId?: string) => {
    const params = new URLSearchParams({ q, type });
    if (projectId) params.set('project_id', projectId);
    return apiFetch<{ results: Array<{ type: string; id: string; [key: string]: unknown }>; total: number }>(
      `/search?${params.toString()}`,
    );
  },
};

const settingsApi = {
  getNotifications: () =>
    apiFetch<Record<string, unknown>>('/settings/notifications'),

  getSecurity: () =>
    apiFetch<{ configured: boolean; webhook_path: string; usage: string }>('/settings/security'),

  saveNotifications: (prefs: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/settings/notifications', {
      method: 'POST',
      body: JSON.stringify(prefs),
    }),

  getPreferences: () =>
    apiFetch<Record<string, unknown>>('/settings/preferences'),

  savePreferences: (prefs: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/settings/preferences', {
      method: 'POST',
      body: JSON.stringify(prefs),
    }),

  githubTokenStatus: () =>
    apiFetch<{ connected: boolean; github_login?: string; last4?: string; scopes?: string; created_at?: string }>(
      '/settings/github/token/status',
    ),

  saveGithubToken: (token: string) =>
    apiFetch<{ github_login: string; last4: string; scopes: string }>('/settings/github/token', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  deleteGithubToken: () =>
    apiFetch<{ connected: boolean }>('/settings/github/token', {
      method: 'DELETE',
    }),
};

const upload = {
  uploadFile: (file: File, commentId?: string, commentType: string = 'incident') => {
    const formData = new FormData();
    formData.append('file', file);
    if (commentId) formData.append('comment_id', commentId);
    formData.append('comment_type', commentType);

    return apiFetch<{ id: string; filename: string; file_url: string; mime_type: string; file_size: number }>('/upload', {
      method: 'POST', body: formData,
    });
  },

  get: (id: string) =>
    apiFetch<Record<string, unknown>>(`/upload/${id}`),

  delete: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/upload/${id}`, { method: 'DELETE' }),
};

const activities = {
  list: (entityType: 'project' | 'deployment' | 'incident' | 'rollback', entityId: string, limit = 30, offset = 0) =>
    apiFetch<Array<Record<string, unknown>>>(`/activities/${entityType}/${entityId}?limit=${limit}&offset=${offset}`),

  count: (entityType: 'project' | 'deployment' | 'incident' | 'rollback', entityId: string) =>
    apiFetch<{ count: number }>(`/activities/${entityType}/${entityId}/count`),
};

const automation = {
  listRules: (triggerType?: string) => {
    const qs = triggerType ? `?trigger_type=${encodeURIComponent(triggerType)}` : '';
    return apiFetch<unknown[]>(`/automation/rules${qs}`);
  },
  createRule: (data: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/automation/rules', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateRule: (ruleId: string, data: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/automation/rules/${ruleId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  deleteRule: (ruleId: string) =>
    apiFetch<{ deleted: boolean }>(`/automation/rules/${ruleId}`, { method: 'DELETE' }),
  listExecutions: (limit = 50) =>
    apiFetch<unknown[]>(`/automation/executions?limit=${limit}`),
  listTriggers: () =>
    apiFetch<{ triggers: Array<Record<string, unknown>> }>('/automation/triggers'),
  testRule: (data: Record<string, unknown>) =>
    apiFetch<{ conditions_met: boolean }>('/automation/test', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};

const scheduledTasks = {
  list: () =>
    apiFetch<unknown[]>('/scheduled-tasks'),

  create: (data: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/scheduled-tasks', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  update: (taskId: string, data: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/scheduled-tasks/${taskId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  remove: (taskId: string) =>
    apiFetch<{ deleted: boolean }>(`/scheduled-tasks/${taskId}`, { method: 'DELETE' }),

  run: (taskId: string) =>
    apiFetch<{ task_id: string; status: string; detail?: string }>(`/scheduled-tasks/${taskId}/run`, {
      method: 'POST',
    }),

  status: () =>
    apiFetch<{ available: boolean; running: boolean | null; jobs: number }>('/scheduled-tasks/status'),
};

const sharing = {
  create: (data: { entity_type: string; entity_id: string; expires_in_days?: number | null; password?: string | null }) =>
    apiFetch<Record<string, unknown> & { url: string }>('/share', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  public: async (entityType: string, entityId: string, token: string, password?: string) =>
    send<{ entity_type: string; entity: Record<string, unknown> }>(`/share/${entityType}/${entityId}`, {
      method: 'POST', cache: 'no-store', body: JSON.stringify({ token, password }),
    }, true),

  mine: () =>
    apiFetch<unknown[]>('/share/mine'),

  revoke: (linkId: string) =>
    apiFetch<{ revoked: boolean }>(`/share/${linkId}`, { method: 'DELETE' }),
};

const security = {
  list: (filters?: { project_id?: string; service_id?: string; severity?: string; status?: string; limit?: number; offset?: number }) => {
    const params = new URLSearchParams();
    if (filters?.project_id) params.set('project_id', filters.project_id);
    if (filters?.service_id) params.set('service_id', filters.service_id);
    if (filters?.severity) params.set('severity', filters.severity);
    if (filters?.status) params.set('status', filters.status);
    if (filters?.limit !== undefined) params.set('limit', String(filters.limit));
    if (filters?.offset !== undefined) params.set('offset', String(filters.offset));
    const qs = params.toString();
    return apiFetch<{ total: number; limit: number; offset: number; incidents: unknown[] }>(
      `/api/security/incidents${qs ? `?${qs}` : ''}`,
    );
  },

  get: (id: string) =>
    apiFetch<Record<string, unknown>>(`/api/security/incidents/${id}`),

  resolve: (id: string, resolutionNotes?: string) =>
    apiFetch<{ status: string; incident: Record<string, unknown> }>(`/api/security/incidents/${id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ resolution_notes: resolutionNotes }),
    }),

  ignore: (id: string, reason: string) =>
    apiFetch<{ status: string; reason: string; incident: Record<string, unknown> }>(`/api/security/incidents/${id}/ignore`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  metrics: (filters?: { project_id?: string; service_id?: string; days?: number }) => {
    const params = new URLSearchParams();
    if (filters?.project_id) params.set('project_id', filters.project_id);
    if (filters?.service_id) params.set('service_id', filters.service_id);
    if (filters?.days !== undefined) params.set('days', String(filters.days));
    const qs = params.toString();
    return apiFetch<Record<string, unknown>>(`/api/security/metrics${qs ? `?${qs}` : ''}`);
  },
};

export interface AutofixFileDetail {
  file: string;
  errors: number;
  fixable_count?: number;
  automation: 'ai' | 'triage' | 'lint' | 'none';
  reason?: string;
  cause?: string;
}

export interface AutofixFinding {
  type: string;
  fixable: boolean;
  detail: string;
  tool?: string;
  automation?: string;
  files?: AutofixFileDetail[];
}

export interface AutofixTicket {
  id: string;
  title: string;
}

export interface AutofixScanResult {
  repo: string;
  stack: string;
  clone_mb: number;
  findings: AutofixFinding[];
  apply_enabled: boolean;
  apply_blocked_reason: string | null;
  ai_available: boolean;
}

export interface AutofixApplyResult {
  status: 'pr_opened' | 'no_changes';
  message?: string;
  branch?: string;
  pr_url?: string;
  files?: string[];
  tickets?: AutofixTicket[];
  ai_fixed?: string[];
  ai_notes?: string[];
}

export interface AutofixRun {
  id: string;
  status: string;
  branch: string | null;
  pr_url: string | null;
  findings: AutofixFinding[] | null;
  created_at: string;
}

const autofixApi = {
  scan: (projectId: string) =>
    apiFetch<AutofixScanResult>('/repo/autofix/scan', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId }),
    }),

  apply: (projectId: string, useAi: boolean) =>
    apiFetch<AutofixApplyResult>('/repo/autofix/apply', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, use_ai: useAi }),
    }),

  runs: (projectId: string) =>
    apiFetch<{ runs: AutofixRun[] }>(
      `/repo/autofix/runs?project_id=${encodeURIComponent(projectId)}`,
    ),
};

export interface ChatGPTStatus {
  connected: boolean;
  email?: string;
  expires_at?: string;
  model?: string;
}

export interface ChatGPTModel {
  slug: string;
  display_name: string;
}

const chatgpt = {
  availability: () =>
    apiFetch<{ available: boolean }>('/auth/chatgpt/availability'),

  status: () => apiFetch<ChatGPTStatus>('/auth/chatgpt/status'),

  start: () =>
    apiFetch<{ authorize_url: string }>('/auth/chatgpt/start', { method: 'POST' }),

  models: () =>
    apiFetch<{ models: ChatGPTModel[]; selected: string }>('/auth/chatgpt/models'),

  setModel: (model: string) =>
    apiFetch<{ model: string }>('/auth/chatgpt/model', {
      method: 'PUT',
      body: JSON.stringify({ model }),
    }),

  disconnect: () =>
    apiFetch<{ disconnected: boolean }>('/auth/chatgpt', { method: 'DELETE' }),
};

type Panel = keyof typeof panelPaths;
type DashboardData = {
  [K in Panel]: (K extends 'security' ? Awaited<ReturnType<typeof security.list>> : unknown[]) | null
};

type DashboardResponse = DashboardData & {
  incident_history?: Record<string, { comments: unknown[]; timeline: unknown[]; feedback: unknown[] }>;
  deployment_feeds?: Record<string, { comments: unknown[]; activity: unknown[] }>;
};

async function fetchDashboard(): Promise<DashboardData> {
  const commit = beginDashboardDetails();
  const data = await send<DashboardResponse>('/api/dashboard');
  const details = new Map<string, unknown>();
  for (const row of (data.incidents ?? []) as { id: string }[]) {
    const h = data.incident_history?.[row.id];
    if (h && Array.isArray(h.comments) && Array.isArray(h.timeline) && Array.isArray(h.feedback)) {
      details.set(`/incidents/${row.id}`, { ...row, ...h });
    }
  }
  for (const [id, feed] of Object.entries(data.deployment_feeds ?? {})) {
    if (Array.isArray(feed.comments)) details.set(`/comments/deployment/${id}`, feed.comments);
    if (Array.isArray(feed.activity)) details.set(`/activities/deployment/${id}?limit=15&offset=0`, feed.activity);
  }
  commit(details);
  return data;
}

// Register each panel in the shared request map synchronously, so individual
// list consumers can join a dashboard already in flight (and vice versa).
async function loadDashboard(fresh = false): Promise<DashboardData> {
  let batch: Promise<DashboardData | undefined> | undefined;
  const entries = await Promise.all((Object.keys(panelPaths) as Panel[]).map(async key => {
    const path = panelPaths[key];
    const value = await sharedRead(path, async () => {
      batch ??= fetchDashboard().catch(error => {
        if ([401, 403, 429].includes(error.status)) throw error;
        // Older servers and deployments in transition still have the list routes.
        return undefined;
      });
      const data = await batch;
      if (data && Object.hasOwn(data, key)) {
        if (data[key] == null) throw new Error('Dashboard panel failed: ' + key);
        return data[key];
      }
      return send<DashboardData[Panel]>(path);
    }, fresh).catch(() => null);
    return [key, value] as const;
  }));
  return Object.fromEntries(entries) as DashboardData;
}

export const api = {
  registration,
  dashboard: { load: loadDashboard },
  auth,
  projects,
  incidents,
  deployments,
  rollback,
  ai,
  chatgpt,
  monitoring,
  notifications,
  audit,
  plugins,
  comments,
  team,
  search: searchApi,
  settings: settingsApi,
  autofix: autofixApi,
  upload,
  activities,
  automation,
  scheduledTasks,
  sharing,
  security,
};
