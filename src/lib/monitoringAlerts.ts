import type { AlertStatus, Incident, MonitoringAlert } from '../types/platform';

export function alertStatusLabel(status: AlertStatus) {
  return status === 'resolved' ? 'Fixed' : status;
}

type LinkedIncident = Pick<Incident, 'id' | 'projectId' | 'status' | 'resolvedAt' | 'ignoredReason'>;

// Preserve the source event so a reopened incident can show the original firing alert again.
export function reconcileAlerts(alerts: MonitoringAlert[], incidents: LinkedIncident[]): MonitoringAlert[] {
  const linked = new Map(incidents.map(incident => [incident.id, incident]));
  return alerts.map(alert => {
    if (alert.status !== 'firing' || !alert.incidentId || !alert.projectId) return alert;
    const incident = linked.get(alert.incidentId);
    if (incident?.projectId !== alert.projectId || incident.status !== 'resolved' ||
        incident.ignoredReason?.trim()) return alert;
    // A provider may reuse the same row for a later occurrence.
    if (incident.resolvedAt && Date.parse(alert.firedAt) > Date.parse(incident.resolvedAt)) return alert;
    return { ...alert, status: 'resolved', resolvedAt: incident.resolvedAt || alert.resolvedAt };
  });
}
