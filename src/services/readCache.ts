// Only these exact, unfiltered reads survive completion. Everything stays in
// this tab and a dashboard response fills the same entries as individual GETs.
export const panelPaths = {
  projects: '/projects',
  incidents: '/incidents',
  notifications: '/notifications',
  deployments: '/deployments',
  alerts: '/monitoring/alerts',
  audit: '/audit?limit=50',
  team: '/team',
  security: '/api/security/incidents',
} as const;

const retained = new Set<string>(Object.values(panelPaths));
const lifetime = 5_000; // shorter than the six-second monitoring poll
const pending = new Map<string, Promise<unknown>>();
const completed = new Map<string, { value: unknown; until: number }>();
let session: string | null = null;

export function invalidateReads() {
  pending.clear();
  completed.clear();
  session = null;
}

export async function sharedRead<T>(path: string, load: () => Promise<T>, fresh = false): Promise<T> {
  const token = localStorage.getItem('idp_jwt');
  if (token !== session) {
    invalidateReads();
    session = token;
  }
  const active = pending.get(path);
  if (active) return structuredClone(await active) as T;
  const cached = completed.get(path);
  if (!fresh && cached && cached.until > performance.now()) return structuredClone(cached.value) as T;
  completed.delete(path);

  const request = load();
  pending.set(path, request);
  try {
    const value = await request;
    // A logout, mutation or live event can detach an older request while it runs.
    if (pending.get(path) === request && token && token === localStorage.getItem('idp_jwt')
      && retained.has(path) && value != null) {
      completed.set(path, { value: structuredClone(value), until: performance.now() + lifetime });
    }
    return value;
  } finally {
    if (pending.get(path) === request) pending.delete(path);
  }
}
