import { apiUrl } from './endpoints';

// Cookie sessions persist only public profile hints and a random session selector.
// A selector alone cannot authenticate any request.
const KEY = 'aether.browserSession';
let memoryAccess: string | null = null;
let memoryRefresh: string | null = null;
let probe: Promise<boolean> | undefined;

export const isCookie = (value: string | null) => value?.startsWith('cookie.') === true;
export const sessionId = () => memoryAccess || localStorage.getItem(KEY);
export const sessionNonce = (id: string) => id.split('.')[2];
export function refreshId() {
  const id = sessionId();
  return id && isCookie(id) && id.endsWith('.renew') ? 'cookie' : memoryRefresh;
}

export function saveSession(access: string, refresh: string | null = null) {
  memoryAccess = null;
  memoryRefresh = null;
  if (isCookie(access)) localStorage.setItem(KEY, access);
  else {
    // A browser that blocks cross-site cookies can still sign in for this tab.
    localStorage.removeItem(KEY);
    memoryAccess = access;
    memoryRefresh = refresh;
  }
  localStorage.removeItem('idp_jwt');
  localStorage.removeItem('idp_refresh_token');
}

export function clearSession() {
  memoryAccess = memoryRefresh = null;
  localStorage.removeItem(KEY);
  localStorage.removeItem('idp_jwt');
  localStorage.removeItem('idp_refresh_token');
}

export function sessionHeaders(id: string | null): Record<string, string> {
  if (!id) return {};
  return isCookie(id)
    ? { 'X-Aether-Browser': '1', 'X-Aether-Session': sessionNonce(id) }
    : { Authorization: 'Bearer ' + id };
}

export async function supportsCookies() {
  if (typeof window === 'undefined' || !import.meta.env.PROD) return false;
  if (!probe) {
    const check = async () => {
      const r = await fetch(apiUrl('/auth/session/probe'), {
        method: 'POST', cache: 'no-store', credentials: 'include', signal: AbortSignal.timeout(60000),
        headers: { 'X-Aether-Browser': '1' },
      });
      if (!r.ok) throw Error('Session check failed. Please retry.');
      return (await r.json()).supported === true;
    };
    probe = (async () => (await check()) || (await check()))()
      .catch(error => { probe = undefined; throw error; });
  }
  return probe;
}

type Envelope = {
  browser_session?: { nonce: string; profile: Record<string, unknown>; renewable: boolean };
  access_token?: string;
  refresh_token?: string | null;
  token?: string;
};

export function unpackSession<T extends Envelope>(data: T): T {
  const session = data?.browser_session;
  if (!session) return data;
  const profile = btoa(Array.from(new TextEncoder().encode(JSON.stringify(session.profile)),
    b => String.fromCharCode(b)).join(''));
  const id = ['cookie', profile, session.nonce, session.renewable ? 'renew' : 'fixed'].join('.');
  return { ...data, access_token: id, token: id, refresh_token: session.renewable ? 'cookie' : null };
}

export function sessionProfile(id: string) {
  const bytes = atob(id.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bytes, c => c.charCodeAt(0))));
}

export async function migrateSession() {
  const old = localStorage.getItem('idp_jwt');
  const refresh = localStorage.getItem('idp_refresh_token');
  if (!old || sessionId()) {
    localStorage.removeItem('idp_jwt');
    localStorage.removeItem('idp_refresh_token');
    return;
  }
  saveSession(old, refresh);
  if (!await supportsCookies()) return;
  const r = await fetch(apiUrl('/auth/session/migrate'), {
    method: 'POST', cache: 'no-store', credentials: 'include', signal: AbortSignal.timeout(15000),
    headers: { Authorization: 'Bearer ' + old, 'X-Aether-Browser': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: refresh }),
  });
  if (r.ok && sessionId() === old) {
    const next = unpackSession(await r.json());
    if (isCookie(next.access_token)) saveSession(next.access_token);
  }
}
