export const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
export const WS_BASE = (import.meta.env.VITE_WS_URL || '').replace(/\/+$/, '');

// The desktop OAuth callbacks and ChatGPT credentials belong to the local
// companion. Never redirect a hosted frontend to a visitor's loopback server.
const localCompanion = import.meta.env.DEV
  && import.meta.env.VITE_LOCAL_INTEGRATIONS === 'true'
  && typeof window !== 'undefined'
  && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

export function apiUrl(path: string): string {
  if (localCompanion && (
    path === '/auth/github/oauth' || path === '/auth/github/exchange'
    || path === '/auth/chatgpt' || path.startsWith('/auth/chatgpt/')
    || path.startsWith('/ai/') || path.startsWith('/repo/autofix/')
    || /^\/incidents\/[^/]+\/remediation$/.test(path)
  )) return path;
  return API_BASE + path;
}
