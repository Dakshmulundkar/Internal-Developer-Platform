import { useState } from 'react';
import { ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, LayoutGrid, LineChart } from 'lucide-react';
import { AreaChart, Area, ResponsiveContainer, Tooltip, XAxis, YAxis, Pie, PieChart, Cell } from 'recharts';
import { usePlatform } from '../context/PlatformContext';
import type { deploymentReport } from '../lib/deploymentReport';

type Report = ReturnType<typeof deploymentReport>;

function Insights({ report }: { report: Report }) {
  const [index, setIndex] = useState(0);
  const { rows, series, breakdown } = report;
  const best = series.reduce((a, b) => a.total > b.total ? a : b);
  const projects = new Set(rows.map(d => d.projectId)).size;
  const cards = [
    { title: 'Busiest day', text: `${best.date} had ${best.total} deployment${best.total === 1 ? '' : 's'}, the most in this period.` },
    { title: 'Project activity', text: `${projects} project${projects === 1 ? '' : 's'} had deployments in the last ${series.length} days.` },
    { title: 'Delivery summary', text: `${breakdown[0].value} of ${rows.length} deployments succeeded. ${breakdown[1].value} failed.` },
  ];
  return (
    <div className="report-insight">
      <div aria-live="polite">
        <strong>{cards[index].title}</strong>
        <p>{cards[index].text}</p>
      </div>
      <div className="insight-controls">
        <button aria-label="Previous insight" onClick={() => setIndex((index + cards.length - 1) % cards.length)}><ChevronLeft size={15} /></button>
        {cards.map((card, i) => (
          <button key={card.title} aria-label={card.title} aria-pressed={index === i} onClick={() => setIndex(i)} />
        ))}
        <button aria-label="Next insight" onClick={() => setIndex((index + 1) % cards.length)}><ChevronRight size={15} /></button>
      </div>
    </div>
  );
}

export function DeploymentOverview({ report }: { report: Report }) {
  const { navigateTo, projects } = usePlatform();
  const { rows, series, breakdown, change } = report;
  const total = rows.length;
  const viewDeployments = () => navigateTo('deployments');
  return (
    <div className="report-charts">
      <section className="dash-panel report-activity">
        <div className="dash-title">
          <h3><LineChart size={18} /> Deployment activity</h3>
          <button title="View deployments" onClick={viewDeployments}><ArrowUpRight size={17} /></button>
        </div>
        <div className="activity-content">
          <div className="report-summary">
            <strong>{total.toLocaleString()}</strong>
            <span>Total deployments</span>
            <div>
              {change !== null && <span className={change > 0 ? 'good' : change < 0 ? 'bad' : ''}
                title={`Compared with the preceding ${series.length} days`}>{change > 0 ? '+' : ''}{change}% · </span>}
              Last {series.length} days
            </div>
            {total > 0 ? <Insights report={report} /> : (
              <div className="report-insight">
                <strong>{projects.length ? 'No activity in range' : 'Connect a project'}</strong>
                <p>{projects.length ? 'Adjust the date range or sync your deployment history.' : 'Register a repository to start tracking builds.'}</p>
                <button onClick={() => navigateTo(projects.length ? 'deployments' : 'create-project')}>
                  {projects.length ? 'View deployments' : 'Onboard project'} <ArrowRight size={14} />
                </button>
              </div>
            )}
          </div>
          <div className="daily-chart" role="img" aria-label={`Daily deployments from ${series[0].date} to ${series[series.length - 1].date}`}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={series} margin={{ left: 0, top: 14, right: 5, bottom: 2 }}>
                <defs>
                  <linearGradient id="volume-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--violet)" stopOpacity={0.19} />
                    <stop offset="100%" stopColor="var(--violet)" stopOpacity={0.025} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="date" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: 'var(--dim)' }}
                  ticks={[series[0].date, series[series.length - 1].date]} tickMargin={10} />
                <YAxis allowDecimals={false} width={32} tickLine={false} axisLine={false}
                  tick={{ fontSize: 11, fill: 'var(--dim)' }} domain={[0, (max: number) => Math.max(1, max)]} />
                <Tooltip isAnimationActive={false} cursor={{ stroke: 'var(--stroke)', strokeDasharray: '4 3' }}
                  content={({ active, payload }) => {
                    const day = payload?.[0]?.payload as Report['series'][number] | undefined;
                    if (!active || !day) return null;
                    return <div className="report-tooltip">
                      <span>{day.date}</span><strong>{day.total} total</strong>
                      <span>{day.successful} successful · {day.failed} failed</span>
                    </div>;
                  }} />
                <Area type="linear" dataKey="total" stroke="var(--violet)" strokeWidth={1.8}
                  fill="url(#volume-fill)" isAnimationActive={false} activeDot={{ r: 4 }} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      <section className="dash-panel report-status">
        <div className="dash-title">
          <h3><LayoutGrid size={17} /> Deployment status</h3>
          <button title="View projects" onClick={() => navigateTo('projects')}><ArrowUpRight size={17} /></button>
        </div>
        <div className="status-content">
          <div className="report-donut" aria-hidden="true">
            {total > 0 && (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={breakdown.filter(group => group.value)} dataKey="value" nameKey="label"
                    innerRadius="86%" outerRadius="99%" startAngle={90} endAngle={-270}
                    stroke="var(--panel)" strokeWidth={3} isAnimationActive={false}>
                    {breakdown.filter(group => group.value).map(group => <Cell key={group.label} fill={group.color} />)}
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
            )}
            <div className="donut-label"><strong>{total.toLocaleString()}</strong>Total builds</div>
          </div>
          <dl>
            {breakdown.map(group => (
              <div key={group.label}>
                <dt><i style={{ background: group.color }} />{group.label}</dt>
                <dd>{group.value.toLocaleString()}</dd>
              </div>
            ))}
          </dl>
        </div>
        <button className="workspace-button" onClick={viewDeployments}>More details <ArrowRight size={15} /></button>
      </section>
    </div>
  );
}
