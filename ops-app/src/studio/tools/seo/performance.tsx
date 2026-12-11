import { useState } from 'react';
import { View, post, useAction, useResource } from '../../../lib';
import { B, Note, Section, today, type Any } from './common';

// Performance: Search Console, Analytics, Business Profile and CRM figures
// for a period, each from a recorded observation with its source and
// period. Without one: "Not available" and the owner step.

const FMT: Record<string, (v: Any, ctr: number | null) => string> = {
  search_performance: (v, ctr) => `${v.impressions} impressions · ${v.clicks} clicks · CTR ${ctr ?? 0}%`,
  analytics_organic: (v) => `${v.sessions} organic sessions · ${v.conversions} conversions`,
  listing_performance: (v) => [v.views != null ? `${v.views} views` : null, v.calls != null ? `${v.calls} calls` : null, v.websiteClicks != null ? `${v.websiteClicks} website clicks` : null, v.directionRequests != null ? `${v.directionRequests} direction requests` : null].filter(Boolean).join(' · ') || 'No figures',
  index_coverage: (v) => `${v.indexed} indexed · ${v.notIndexed} not indexed`,
};

export function SeoPerformance({ projectId }: { projectId: string }) {
  const [days, setDays] = useState<'28' | '90'>('28');
  const [r, reload] = useResource<Any>(`${B}/projects/${projectId}/performance?days=${days}`);
  return (
    <>
      <div className="ws-tabs" role="group" aria-label="Period">
        <button type="button" aria-pressed={days === '28'} onClick={() => setDays('28')}>Last 28 days</button>
        <button type="button" aria-pressed={days === '90'} onClick={() => setDays('90')}>Last 90 days</button>
      </div>
      <View r={r} retry={reload} loading="Loading performance">
        {(d) => (
          <>
            <p className="ws-note" style={{ marginTop: 0 }}>{d.period.start} to {d.period.end}. Figures whose own period overlaps this one are listed with their period and source; nothing is added up across different periods.</p>
            <div className="seo-grid two">
              {d.sections.map((s: Any) => (
                <Section key={s.kind} id={`seo-perf-${s.kind}`} title={s.title}>
                  {s.available ? (
                    <ul className="ws-rows ws-card">
                      {s.rows.map((o: Any) => <li key={o.id}><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">{FMT[s.kind](o.value, o.ctr)}</span><span className="ws-row-support">{o.periodStart && o.periodEnd ? `${o.periodStart} to ${o.periodEnd}` : o.observedOn} · {o.source}{o.providerMode === 'fixture' && !/test/.test(o.source) ? ' (test data)' : ''}</span></span></div></li>)}
                    </ul>
                  ) : <Note>{s.missing}</Note>}
                </Section>
              ))}
              <Section id="seo-perf-crm" title="Inquiries (CRM)">
                {d.crm.available ? <p className="seo-lead"><b>{d.crm.total}</b> {d.crm.total === 1 ? 'inquiry' : 'inquiries'} recorded ({d.crm.rows.map((x: Any) => `${x.periodStart}: ${x.value}, ${x.source}`).join('; ')}).</p> : null}
                <Note>{d.crm.note}</Note>
              </Section>
            </div>
            <RecordFigure projectId={projectId} reload={reload} />
          </>
        )}
      </View>
    </>
  );
}

function RecordFigure({ projectId, reload }: { projectId: string; reload: () => void }) {
  const a = useAction();
  const [f, setF] = useState(() => ({ kind: 'search_performance', a: '', b: '', c: '', d: '', periodStart: new Date(Date.now() - 27 * 86_400_000).toISOString().slice(0, 10), periodEnd: today(), source: '' }));
  const n = (s: string) => (s.trim() === '' ? null : Number(s));
  const value = () => f.kind === 'search_performance' ? { impressions: Number(f.a), clicks: Number(f.b) }
    : f.kind === 'analytics_organic' ? { sessions: Number(f.a), conversions: Number(f.b) }
      : { views: n(f.a), calls: n(f.b), websiteClicks: n(f.c), directionRequests: n(f.d) };
  const labels = f.kind === 'search_performance' ? ['Impressions', 'Clicks'] : f.kind === 'analytics_organic' ? ['Organic sessions', 'Conversions'] : ['Views', 'Calls', 'Website clicks', 'Direction requests'];
  return (
    <details className="seo-issue" style={{ marginTop: 24 }}>
      <summary><span className="ws-row-title">Record figures from a report</span></summary>
      <form className="seo-form body" onSubmit={(e) => { e.preventDefault(); void a.run(() => post(`${B}/projects/${projectId}/observations`, { kind: f.kind, periodStart: f.periodStart, periodEnd: f.periodEnd, observedOn: today(), value: value(), source: f.source.trim() }), 'Recorded with its source.').then(reload); }}>
        <label>Report<select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="search_performance">Search Console performance</option><option value="analytics_organic">Analytics organic traffic</option><option value="listing_performance">Business Profile performance</option></select></label>
        <div className="pair">
          {labels.map((l, i) => { const k = (['a', 'b', 'c', 'd'] as const)[i]; return <label key={l}>{l}<input type="number" min={0} required={f.kind !== 'listing_performance'} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>; })}
        </div>
        <div className="pair">
          <label>From<input type="date" required value={f.periodStart} max={today()} onChange={(e) => setF({ ...f, periodStart: e.target.value })} /></label>
          <label>To<input type="date" required value={f.periodEnd} max={today()} onChange={(e) => setF({ ...f, periodEnd: e.target.value })} /></label>
        </div>
        <label>Source<input required minLength={3} maxLength={300} placeholder="Search Console export, all queries" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} /></label>
        <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" className="secondary" disabled={a.busy}>Record</button></div>
        {a.node}
      </form>
    </details>
  );
}
