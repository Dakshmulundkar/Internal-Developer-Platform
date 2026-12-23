import { Boxes, CheckCircle2, XCircle, Loader2, Rocket, type LucideIcon } from 'lucide-react';

type Metric = {
  label: string;
  value: string | number;
  icon: LucideIcon;
  tone?: 'positive' | 'negative' | 'violet' | 'caution';
  note?: string;
  selected?: boolean;
  choose?: () => void;
};

export function WorkspaceMetrics({ items, label }: { items: Metric[]; label: string }) {
  return (
    <section className="workspace-metrics" aria-label={label}>
      {items.map(({ label, value, icon: Icon, tone, note, selected, choose }) => {
        const content = <>
          <span className="metric-heading"><Icon size={16} />{label}</span>
          <span className="metric-reading"><strong>{value}</strong>{note && <small>{note}</small>}</span>
        </>;
        return choose
          ? <button key={label} type="button" data-tone={tone} aria-pressed={selected} onClick={choose}>{content}</button>
          : <div key={label} data-tone={tone}>{content}</div>;
      })}
    </section>
  );
}

export function ReleaseMetrics({ rows, filter, onChange, services = false }: {
  rows: { status: string }[];
  filter: string;
  onChange: (value: string) => void;
  services?: boolean;
}) {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
  const options = [
    { key: 'all', label: services ? 'All projects' : 'All deployments', icon: services ? Boxes : Rocket },
    { key: 'ready', label: services ? 'Active' : 'Successful', icon: CheckCircle2, tone: 'positive' },
    { key: 'building', label: 'Building', icon: Loader2, tone: 'violet' },
    { key: 'failed', label: services ? 'Failing' : 'Failed', icon: XCircle, tone: 'negative' },
  ] as const;
  return <WorkspaceMetrics label="Filter by status" items={options.map(option => {
    const value = option.key === 'all' ? rows.length : counts.get(option.key) ?? 0;
    return {
      ...option, value, selected: filter === option.key,
      note: rows.length && option.key !== 'all' ? Math.round(100 * value / rows.length) + '%' : undefined,
      choose: () => onChange(filter === option.key ? 'all' : option.key),
    };
  })} />;
}
