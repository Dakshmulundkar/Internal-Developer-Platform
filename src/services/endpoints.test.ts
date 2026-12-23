import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function routes(host = 'localhost', dev = true) {
  vi.stubGlobal('window', { location: { hostname: host } });
  vi.stubEnv('DEV', dev);
  vi.stubEnv('VITE_API_URL', 'https://api.example.test/');
  vi.stubEnv('VITE_WS_URL', 'wss://api.example.test/');
  vi.stubEnv('VITE_LOCAL_INTEGRATIONS', 'true');
  return import('./endpoints');
}

describe('API routing', () => {
  it('routes dashboard data, password auth, refresh and sockets to the configured host', async () => {
    const { apiUrl, WS_BASE } = await routes();
    for (const path of ['/projects', '/deployments', '/auth/me', '/auth/login', '/auth/refresh',
      '/auth/github/setup', '/incidents/123', '/api/security/incidents', '/audit?limit=50']) {
      expect(apiUrl(path)).toBe('https://api.example.test' + path);
    }
    expect(WS_BASE).toBe('wss://api.example.test');
  });

  it('preserves the development companion for local login and AI operations', async () => {
    const { apiUrl } = await routes();
    for (const path of ['/auth/chatgpt', '/auth/chatgpt/availability', '/auth/chatgpt/oauth',
      '/auth/github/oauth', '/ai/analyze', '/repo/autofix/scan', '/incidents/123/remediation']) {
      expect(apiUrl(path)).toBe(path);
    }
  });

  it.each([['localhost', false], ['app.example.test', true]] as const)(
    'avoids the companion for host %s and dev=%s', async (host, dev) => {
      const { apiUrl } = await routes(host, dev);
      expect(apiUrl('/auth/github/oauth')).toBe('https://api.example.test/auth/github/oauth');
      expect(apiUrl('/auth/chatgpt/availability')).toBe('https://api.example.test/auth/chatgpt/availability');
    },
  );

  it('keeps relative API URLs in proxy mode', async () => {
    vi.stubEnv('VITE_API_URL', '');
    vi.stubEnv('VITE_LOCAL_INTEGRATIONS', '');
    const { apiUrl } = await import('./endpoints');
    expect(apiUrl('/projects')).toBe('/projects');
  });
});
