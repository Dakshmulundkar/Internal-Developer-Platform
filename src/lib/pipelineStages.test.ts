import { describe, expect, it } from 'vitest';
import { gateStages, normalizeStages, pipelineProgress, stageNames, type DeployStage } from './pipelineStages';

describe('normalizeStages', () => {
  it('passes valid arrays through with statuses validated', () => {
    const out = normalizeStages([
      { name: 'Build', status: 'success', durationMs: 100 },
      { name: 'Deploy', status: 'bogus', durationMs: 'x' },
    ]);
    expect(out).toEqual([
      { name: 'Build', status: 'success', durationMs: 100 },
      { name: 'Deploy', status: 'pending', durationMs: 0 },
    ]);
  });

  it('parses JSON strings (text columns)', () => {
    const out = normalizeStages('[{"name":"Build","status":"success","durationMs":5}]');
    expect(out).toEqual([{ name: 'Build', status: 'success', durationMs: 5 }]);
  });

  it('never throws on garbage input', () => {
    for (const bad of [undefined, null, 42, 'not-json{{{', '{"a":1}', [null, 7, 'x', {}]]) {
      expect(normalizeStages(bad)).toEqual([]);
    }
    // nameless entries are dropped, never crash
    expect(normalizeStages([{ status: 'success' }, { name: 5 }])).toEqual([]);
  });
});

describe('gateStages', () => {
  it('preserves every success before a failure and pends everything after', () => {
    const out = gateStages([
      { name: 'build', status: 'success' },
      { name: 'security', status: 'success' },
      { name: 'test', status: 'failed' },
      { name: 'deploy', status: 'success' },
    ]);
    expect(out.map(s => s.status)).toEqual(['success', 'success', 'failed', 'pending']);
  });

  it('treats running as blocking like failed', () => {
    const out = gateStages([
      { name: 'build', status: 'running' },
      { name: 'deploy', status: 'success' },
    ]);
    expect(out.map(s => s.status)).toEqual(['running', 'pending']);
  });

  it('leaves all-green runs untouched', () => {
    const input = [
      { name: 'build', status: 'success' },
      { name: 'deploy', status: 'success' },
    ];
    expect(gateStages(input).map(s => s.status)).toEqual(['success', 'success']);
  });
});

describe('pipelineProgress', () => {
  const stages = (...states: DeployStage['status'][]) => states.map((status, i) =>
    ({ name: stageNames[i], status, durationMs: i + 1 }));

  it('shows three completed stages after an abort during deploy', () => {
    const result = pipelineProgress({ status: 'canceled', stages: stages('success','success','success','running') });
    expect(result.map(s => s.status)).toEqual(['success','success','success','pending']);
  });

  it('stops at a failed test even when rows arrive out of order', () => {
    const result = pipelineProgress({ status: 'failed', stages: stages('success','success','failed','success').reverse() });
    expect(result.map(s => s.status)).toEqual(['success','success','failed','pending']);
    expect(result[2].durationMs).toBe(3);
  });

  it('keeps reported deployment results independent of current credentials', () => {
    const result = pipelineProgress({ status: 'ready', stages: stages('success','success','success','success') });
    expect(result.every(s => s.status === 'success')).toBe(true);
  });

  it('does not invent security or test results for a provider-only release', () => {
    expect(pipelineProgress({ status: 'ready' }).map(s => s.status)).toEqual(['pending','pending','pending','success']);
    expect(pipelineProgress({ status: 'canceled' }).every(s => s.status === 'pending')).toBe(true);
  });
});
