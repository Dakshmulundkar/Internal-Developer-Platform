import { describe, expect, it } from 'vitest';
import type { Deployment } from '../types/platform';
import { deploymentCsv, deploymentReport } from './deploymentReport';

const now = new Date(2026, 2, 10, 14);
function deploy(day: number, status: Deployment['status']): Deployment {
  return {
    id: String(day), projectId: 'a', projectName: 'main, "site"', version: 'v1', branch: '=test',
    provider: 'vercel', durationMs: 4000, status, createdAt: new Date(2026, 2, day).toISOString(),
    commitHash: 'abc', commitMessage: 'Update', author: 'Sam',
  };
}

describe('dashboard deployment report', () => {
  it('includes the first local midnight and compares with the preceding window', () => {
    const result = deploymentReport([deploy(4, 'ready'), deploy(10, 'failed'), deploy(3, 'ready'),
      deploy(-4, 'failed'), deploy(11, 'building')], 7, now);
    expect(result.rows.map(d => d.id)).toEqual(['10', '4']);
    expect(result.series.map(d => d.total)).toEqual([1, 0, 0, 0, 0, 0, 1]);
    expect(result.change).toBe(100);
    expect(result.successRate).toBe(50);
  });

  it('counts each status once and retains the existing success definition', () => {
    const report = deploymentReport([deploy(4, 'rolled_back'), deploy(5, 'queued'),
      deploy(6, 'building'), deploy(7, 'canceled')], 30, now);
    expect(report.breakdown.map(group => group.value)).toEqual([1, 0, 2, 1]);
    expect(report.successRate).toBe(25);
    expect(report.change).toBeNull();
    expect(deploymentReport([], 90, now).successRate).toBeNull();
  });

  it('quotes commas, double quotes and spreadsheet formulas on export', () => {
    expect(deploymentCsv([deploy(6, 'ready')])).toContain(`"main, ""site""","v1","'=test"`);
  });
});
