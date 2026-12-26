import type { Deployment } from '../types/platform';

export type DeployStage = NonNullable<Deployment['stages']>[number];

export interface NormalizedStage {
  name: string;
  status: DeployStage['status'];
  durationMs: number;
}

const VALID_STATUSES = ['pending', 'running', 'success', 'failed'] as const;

function toStage(s: unknown): NormalizedStage | null {
  if (!s || typeof s !== 'object') return null;
  const o = s as { name?: unknown; status?: unknown; durationMs?: unknown };
  if (typeof o.name !== 'string') return null;
  const st = String(o.status).trim().toLowerCase();
  return {
    name: String(o.name),
    status: VALID_STATUSES.find(value => value === st) ?? 'pending',
    durationMs: Number(o.durationMs) || 0,
  };
}

/** Parse stages from array, JSON string, or anything else. Never throws. */
export function normalizeStages(stages: unknown): NormalizedStage[] {
  let arr: unknown = stages;
  if (typeof arr === 'string') {
    try {
      arr = JSON.parse(arr);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(arr)) return [];
  const out: NormalizedStage[] = [];
  for (const s of arr) {
    const stage = toStage(s);
    if (stage) out.push(stage);
  }
  return out;
}

/**
 * Failure gate: once a stage is failed/running, everything after it is
 * 'not run' (pending). Earlier successes are preserved untouched.
 */
export function gateStages<T extends { name: string; status: string }>(items: T[]) {
  let blocked = false;
  return items.map(stage => {
    if (blocked) return { ...stage, status: 'pending' as const };
    if (stage.status === 'failed' || stage.status === 'running') blocked = true;
    return stage;
  });
}

export const stageNames = ['Build', 'Security', 'Test', 'Deploy'] as const;

/** The historical run owns its results, even if a plugin is later disconnected. */
export function pipelineProgress(run: Pick<Deployment, 'stages' | 'status'>): DeployStage[] {
  const byName = new Map(normalizeStages(run.stages).map(s => [s.name.trim().toLowerCase(), s]));
  const ordered = stageNames.map((name): DeployStage => {
    const stage = byName.get(name.toLowerCase());
    // A successful release proves deployment, but doesn't prove optional checks ran.
    const status = stage?.status ?? (name === 'Deploy' && run.status === 'ready' ? 'success' : 'pending');
    return { name, status, durationMs: stage?.durationMs ?? 0 };
  });
  return gateStages(ordered).map(stage => run.status === 'canceled' && stage.status === 'running'
    ? { ...stage, status: 'pending' } : stage);
}
