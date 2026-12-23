import type { Deployment } from '../types/platform';

export const statusGroups = [
  { label: 'Successful', statuses: ['ready', 'rolled_back'], color: '#94a6ff' },
  { label: 'Failed', statuses: ['failed'], color: '#7850dc' },
  { label: 'In progress', statuses: ['building', 'queued'], color: '#4369f4' },
  { label: 'Canceled', statuses: ['canceled'], color: '#be79fa' },
];

// Use local calendar boundaries for both the chart labels and the selected window.
export function deploymentReport(deployments: Deployment[], days: number, now = new Date()) {
  const dateAt = (offset: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  const previousStart = dateAt(1 - 2 * days);
  const start = dateAt(1 - days);
  const series = Array.from({ length: days }, (_, offset) => {
    const date = dateAt(offset + 1 - days);
    return {
      date: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
      timestamp: date.getTime(), total: 0, successful: 0, failed: 0,
    };
  });
  const byDate = new Map(series.map(day => [day.timestamp, day]));
  const rows: Deployment[] = [];
  let previousTotal = 0;
  for (const deployment of deployments) {
    const date = new Date(deployment.createdAt);
    if (date > now || date < previousStart) continue;
    if (date < start) {
      previousTotal++;
      continue;
    }
    const day = byDate.get(date.setHours(0, 0, 0, 0));
    if (!day) continue;
    rows.push(deployment);
    day.total++;
    if (statusGroups[0].statuses.includes(deployment.status)) day.successful++;
    if (deployment.status === 'failed') day.failed++;
  }
  rows.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const breakdown = statusGroups.map(group => ({
    ...group,
    value: rows.filter(d => group.statuses.includes(d.status)).length,
  }));
  const successRate = rows.length ? Math.round(breakdown[0].value * 100 / rows.length) : null;
  const change = previousTotal ? Math.round((rows.length / previousTotal - 1) * 100) : null;
  return { rows, series, breakdown, successRate, change };
}

export function deploymentCsv(rows: Deployment[]) {
  const quote = (value: string) => {
    const safe = /^[\s]*[=+@-]/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return [
    'Project,Version,Branch,Provider,Status,Duration (ms),Created',
    ...rows.map(d => [d.projectName, d.version, d.branch, d.provider, d.status,
      String(d.durationMs), d.createdAt].map(quote).join(',')),
  ].join('\r\n');
}
