import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearSession, migrateSession, refreshId, saveSession, sessionHeaders, sessionId, sessionProfile, unpackSession } from './session';

const storage = new Map<string, string>();
beforeEach(() => {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
    removeItem: (k: string) => storage.delete(k),
  });
});
afterEach(() => {
  clearSession();
  storage.clear();
  vi.unstubAllGlobals();
});

it('stores only a public profile selector and never submits it as a bearer', () => {
  const response = unpackSession<{ browser_session: { nonce: string; renewable: boolean; profile: Record<string, unknown> }; access_token?: string }>({
    browser_session: { nonce: 'abc123', renewable: true, profile: { sub: 'u1', name: 'Renée' } },
  });
  saveSession(response.access_token!);
  expect(sessionHeaders(sessionId())).toEqual({ 'X-Aether-Browser': '1', 'X-Aether-Session': 'abc123' });
  expect(sessionProfile(sessionId()!).name).toBe('Renée');
  expect(refreshId()).toBe('cookie');
  expect(storage.has('idp_jwt')).toBe(false);
  expect(storage.has('idp_refresh_token')).toBe(false);
});

it('keeps legacy and cookie-blocked sessions in memory only', async () => {
  storage.set('idp_jwt', 'old-access');
  storage.set('idp_refresh_token', 'old-refresh');
  await migrateSession();
  expect(storage.size).toBe(0);
  expect(sessionId()).toBe('old-access');
  expect(refreshId()).toBe('old-refresh');
  clearSession();
  expect(sessionId()).toBeNull();
  expect(refreshId()).toBeNull();
});
