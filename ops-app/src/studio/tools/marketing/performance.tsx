import { useState } from 'react';
import { shortDateOr, useResource, View } from './api';
import { usd, type Any } from './util';

// Performance 7/30/90 from recorded data: spend (owner), inquiries, cost
// per inquiry, client revenue, weekly trend, rule-based recommendations.
// Platform metrics say "Not available — connect ad account".

function Fig({ label, f, fmt }: { label: string; f: { value: number | null; reason: string | null }; fmt: (v: number) => string }) {
  return <>
    <dt>{label}</dt>
    <dd>{f.value == null ? 'Not available' : fmt(f.value)}</dd>
    {f.value == null && f.reason ? <dd className="na">{f.reason}</dd> : null}
  </>;
}

export function PerformanceTab({ projectId }: { projectId: string }) {
  const [days, setDays] = useState<'7' | '30' | '90'>('30');
  const [r, reload] = useResource<Any>(`/api/studio-tools/marketing/projects/${projectId}/performance?days=${days}`);
  const count = (v: number) => v.toLocaleString();
  return (
    <>
      <div className="mk-head">
        <h3>Performance</h3>
      </div>
      <div className="ws-tabs" role="group" aria-label="Period">
        {(['7', '30', '90'] as const).map((d) => <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}>{d} days</button>)}
      </div>
      <View r={r} retry={reload} loading="Loading performance">
        {(p) => (
          <>
            <p className="ws-note">{p.period.label}: {shortDateOr(`${p.period.fromDate}T12:00:00`)} to {shortDateOr(`${p.period.toDate}T12:00:00`)} ({p.period.timezone}). From recorded numbers only.</p>
            <div className="ws-cols ws-section">
              <section aria-labelledby="mk-pf-rec">
                <h4 id="mk-pf-rec" className="ws-h2">Recorded results</h4>
                <dl className="mk-fig ws-card">
                  <Fig label="Spend" f={p.figures.spend} fmt={usd} />
                  <Fig label="Inquiries" f={p.figures.leads} fmt={count} />
                  <Fig label="Cost per inquiry" f={p.figures.cpl} fmt={usd} />
                  <Fig label="Target cost per inquiry" f={p.figures.targetCpl} fmt={usd} />
                  <Fig label="Client revenue (not attributed)" f={p.figures.clientRevenue} fmt={usd} />
                  <Fig label="Attributed revenue" f={p.figures.attributedRevenue} fmt={usd} />
                </dl>
                {p.previous.spendMinor != null || p.previous.leads != null ? (
                  <p className="ws-note">Previous {p.period.days} days: {p.previous.spendMinor != null ? `spend ${usd(p.previous.spendMinor)}` : 'no spend recorded'}, {p.previous.leads != null ? `${p.previous.leads} inquiries` : 'no inquiries recorded'}.</p>
                ) : null}
                {p.sources.leads.length ? <p className="ws-note">Inquiry source: {p.sources.leads.join(', ')}.</p> : null}
                {p.sources.spend ? <p className="ws-note">Spend source: {p.sources.spend}.</p> : null}
              </section>
              <section aria-labelledby="mk-pf-plat">
                <h4 id="mk-pf-plat" className="ws-h2">Ad platform</h4>
                <ul className="ws-rows ws-card">
                  {p.platform.map((x: Any) => <li key={x.key}><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">{x.label}</span><span className="ws-row-support">{x.reason}</span></span></div></li>)}
                </ul>
                <ol className="ws-note" style={{ paddingLeft: 18 }}>{p.setup.map((s: string) => <li key={s}>{s}</li>)}</ol>
              </section>
            </div>
            {p.trend.length ? (
              <section className="ws-section ws-card" aria-labelledby="mk-pf-trend">
                <table className="mk-trend">
                  <caption id="mk-pf-trend">Weekly trend</caption>
                  <thead><tr><th scope="col">Week</th><th scope="col">Spend</th><th scope="col">Inquiries</th><th scope="col">Cost per inquiry</th></tr></thead>
                  <tbody>
                    {p.trend.map((b: Any) => (
                      <tr key={b.from}>
                        <th scope="row" style={{ fontWeight: 400 }}>{shortDateOr(`${b.from}T12:00:00`)}</th>
                        <td>{b.spendMinor == null ? (p.role === 'owner' ? '—' : 'Owner only') : b.spendMinor ? usd(b.spendMinor) : '—'}</td>
                        <td>{b.leads == null ? '—' : b.leads}</td>
                        <td>{b.cplMinor == null ? '—' : usd(b.cplMinor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="ws-note">“—” means nothing was recorded for that week.</p>
              </section>
            ) : null}
            <section className="ws-section" aria-labelledby="mk-pf-recs">
              <h4 id="mk-pf-recs" className="ws-h2">Recommendations</h4>
              {p.recommendations.length ? (
                <ul className="ws-rows ws-card">
                  {p.recommendations.map((x: Any) => <li key={x.rule}><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">{x.title}</span><span className="ws-row-support">{x.evidence} {x.text}</span></span></div></li>)}
                </ul>
              ) : <p className="ws-note" style={{ marginTop: 0 }}>{p.recommendationsNote}</p>}
            </section>
          </>
        )}
      </View>
    </>
  );
}
