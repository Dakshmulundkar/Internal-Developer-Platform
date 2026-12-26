import { describe, expect, it } from 'vitest';
import type { MonitoringAlert } from '../types/platform';
import { alertStatusLabel, reconcileAlerts } from './monitoringAlerts';

const alert: MonitoringAlert = {
  id: 'a', source: 'grafana', title: 'Latency spike', description: '', severity: 'high',
  status: 'firing', projectId: 'p', incidentId: 'i', firedAt: '2026-01-01T12:00:00Z',
};
const fixed = { id: 'i', projectId: 'p', status: 'resolved' as const, resolvedAt: '2026-01-01T12:01:00Z' };

describe('linked monitoring alerts', () => {
  it('clears both fixed alerts even when a legacy resolution lacks a timestamp', () => {
    const rows = reconcileAlerts([alert, { ...alert, id: 'b', incidentId: 'j' }],
      [fixed, { ...fixed, id: 'j', resolvedAt: undefined }]);
    expect(rows.filter(row => row.status === 'firing')).toHaveLength(0);
    expect(rows.map(row => alertStatusLabel(row.status))).toEqual(['Fixed', 'Fixed']);
    expect(rows.map(row => row.resolvedAt)).toEqual([fixed.resolvedAt, undefined]);
  });

  it('preserves the original signal when the incident reopens', () => {
    reconcileAlerts([alert], [fixed]);
    expect(reconcileAlerts([alert], [{ ...fixed, status: 'open' }])[0].status).toBe('firing');
  });

  it('does not clear unrelated, ignored, or missing incidents', () => {
    expect(reconcileAlerts([alert], [{ ...fixed, projectId: 'other' }])[0]).toBe(alert);
    expect(reconcileAlerts([alert], [{ ...fixed, ignoredReason: 'noise' }])[0]).toBe(alert);
    expect(reconcileAlerts([alert], [])[0]).toBe(alert);
    expect(reconcileAlerts([{ ...alert, incidentId: undefined }], [fixed])[0].status).toBe('firing');
  });

  it('keeps later recurrences visible and respects the provider state', () => {
    const rows = reconcileAlerts([{ ...alert, firedAt: '2026-01-01T12:02:00Z' },
      { ...alert, status: 'pending' }, { ...alert, status: 'resolved' }], [fixed]);
    expect(rows.map(row => row.status)).toEqual(['firing', 'pending', 'resolved']);
  });
});
