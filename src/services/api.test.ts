import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { invalidateReads, panelPaths } from './readCache';

const fetchMock = vi.fn<typeof fetch>();
const snapshot = {
  projects: [{ id: 'p' }], deployments: [{ id: 'd' }], incidents: [],
  alerts: [], team: [], notifications: [], audit: [],
  security: { incidents: [], total: 0, offset: 0, limit: 50 },
};
let session = 'first';

beforeEach(() => {
  session = 'first';
  vi.stubGlobal('localStorage', { getItem: () => session });
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockImplementation(async url =>
    Response.json(String(url).endsWith('/api/dashboard') ? snapshot : []));
});

afterEach(() => {
  invalidateReads();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('keeps share passwords and team tokens out of request URLs', async () => {
  await api.sharing.public('project', 'p', 'share-secret', 'private-password');
  await api.team.acceptInvite('m', 'invite-secret');
  await api.team.declineInvite('m', 'invite-secret');
  for (const [url, options] of fetchMock.mock.calls) {
    expect(String(url)).not.toMatch(/secret|password|\?/);
    expect(options?.method).toBe('POST');
  }
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
    token: 'share-secret', password: 'private-password',
  });
  for (const [, options] of fetchMock.mock.calls.slice(1)) {
    expect(options?.headers).toMatchObject({ 'X-Invite-Token': 'invite-secret' });
  }
});

describe('email sessions', () => {
  it('sends the current bearer immediately and never retries logout under another session', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ detail: 'Expired' }, { status: 401 }));
    const pending = api.auth.logout();
    session = 'second';
    await expect(pending).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'POST', keepalive: true, headers: { Authorization: 'Bearer first' },
    });
  });

  it('propagates duplicate and invalid-password messages to the form without refreshing', async () => {
    const duplicate = 'An account with this email already exists. Please sign in.';
    fetchMock.mockResolvedValueOnce(Response.json({ detail: duplicate }, { status: 409 }));
    await expect(api.auth.register('qa@example.org', 'password', 'Test')).rejects.toThrow(duplicate);
    const invalid = 'Invalid email or password.';
    fetchMock.mockResolvedValueOnce(Response.json({ detail: invalid }, { status: 401 }));
    await expect(api.auth.login('qa@example.org', 'incorrect')).rejects.toThrow(invalid);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('dashboard reads', () => {
  const recent = {
    ...snapshot,
    incidents: [{ id: 'i', comments: [] }],
    incident_history: { i: { comments: [{ id: 'c' }], timeline: [], feedback: [] } },
    deployment_feeds: { d: { activity: [{ id: 'a' }], comments: [] } },
  };

  it('reuses only complete matching reads for a short time', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(Response.json(recent));
    await api.dashboard.load();
    expect((await api.incidents.get('i')).comments).toEqual([{ id: 'c' }]);
    expect(await api.comments.list('deployment', 'd')).toEqual([]);
    expect(await api.activities.list('deployment', 'd', 15)).toEqual([{ id: 'a' }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await api.activities.list('deployment', 'd', 30);
    await api.incidents.get('elsewhere');
    vi.advanceTimersByTime(5001);
    await api.incidents.get('i');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('discards stale detail results after a write or a session change', async () => {
    let finish!: (value: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = api.dashboard.load();
    invalidateReads();
    finish(Response.json(recent));
    await pending;
    await api.incidents.get('i');
    fetchMock.mockResolvedValueOnce(Response.json(recent));
    await api.dashboard.load();
    session = 'second';
    await api.incidents.get('i');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('keeps the original request for incomplete histories', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({
      ...recent, incident_history: { i: { comments: [], timeline: [] } },
    }));
    await api.dashboard.load();
    await api.incidents.get('i');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shares a single call across overlapping dashboard and individual reads', async () => {
    const [first, second, deployments] = await Promise.all([
      api.dashboard.load(), api.dashboard.load(), api.deployments.list(),
    ]);
    expect(first).toEqual(snapshot);
    expect(second).toEqual(snapshot);
    expect(deployments).toEqual(snapshot.deployments);
    first.deployments!.pop();
    expect(await api.deployments.list()).toEqual(snapshot.deployments);
    expect(await api.dashboard.load()).toEqual(snapshot);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('expires automatically and bypasses completed reads for explicit refresh', async () => {
    vi.useFakeTimers();
    await api.dashboard.load();
    await api.dashboard.load(true);
    await api.monitoring.getAlerts(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(5001);
    await api.dashboard.load();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('does not cache rejected or partial panels as successful reads', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...snapshot, incidents: null }));
    expect((await api.dashboard.load()).incidents).toBeNull();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await expect(api.incidents.list()).rejects.toMatchObject({ status: 500 });
    expect(await api.incidents.list()).toEqual([]);
    expect(await api.projects.list()).toEqual(snapshot.projects);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('falls back to the original eight reads on an older host, never on auth failure', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await api.dashboard.load();
    expect(fetchMock.mock.calls.slice(1).map(([url]) => {
      const u = new URL(String(url), 'http://localhost');
      return u.pathname + u.search;
    })).toEqual(Object.values(panelPaths));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await api.dashboard.load(true)).projects).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });

  it('does not let a detached read overwrite the next session or a live update', async () => {
    let finish!: (value: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const old = api.projects.list();
    session = 'second';
    expect(await api.projects.list()).toEqual([]);
    finish(Response.json([{ id: 'old' }]));
    await old;
    expect(await api.projects.list()).toEqual([]);
    invalidateReads();
    await api.projects.list();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('never merges writes, and invalidates list results on writes', async () => {
    await api.dashboard.load();
    await Promise.all([api.notifications.markAllRead(), api.notifications.markAllRead()]);
    await api.notifications.list();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('keeps filters separate and only shares pending invite reads in flight', async () => {
    await Promise.all([api.team.list('a'), api.team.list('b'), api.team.list('a')]);
    await Promise.all([api.team.getPendingInvites(), api.team.getPendingInvites()]);
    await api.team.getPendingInvites();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
