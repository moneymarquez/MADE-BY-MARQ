import { View, useResource } from '../lib';
import './sprint-panel.css';

// Sprint results (docs/sprint-90, slice 4): weekly cohorts by lane, cash
// milestones and one recommendation. Owner only, while OPS_FLAG_SPRINT is on.

type Funnel = { contacted: number; responded: number; meetings: number; held: number; paid: number };
type Week = { week: number; from: string; to: string; days: number; complete: boolean; lanes: { quick_wins: Funnel; growth: Funnel }; total: Funnel; netMinor: number };

const usd = (minor: number) => `${minor < 0 ? '−' : ''}$${(Math.abs(minor) / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '—');
const short = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const STAGES: Array<[keyof Funnel, string]> = [['contacted', 'Reached'], ['responded', 'Responded'], ['meetings', 'Meetings'], ['held', 'Held'], ['paid', 'Paid']];

function csv(weeks: Week[]) {
  const rows = [['week', 'from', 'to', 'complete', 'lane', ...STAGES.map(([k]) => k), 'net_receipts_usd']];
  for (const w of weeks) for (const lane of ['quick_wins', 'growth', 'total'] as const) {
    const f = lane === 'total' ? w.total : w.lanes[lane];
    rows.push([String(w.week), w.from, w.to, String(w.complete), lane, ...STAGES.map(([k]) => String(f[k])), lane === 'total' ? (w.netMinor / 100).toFixed(2) : '']);
  }
  return rows.map((r) => r.join(',')).join('\n');
}

export function SprintResultsPage() {
  const [r, reload] = useResource<any>('/api/sprint/results');
  return (
    <div className="mbm-dash sp-top">
      <View r={r} retry={reload}>
        {(d) => {
          if (!d.sprint) return <section className="mbm-glass sp-panel"><h2>Sprint results</h2><p className="sp-muted">No sprint yet. Start day 1 from Home.</p></section>;
          const rep = d.report;
          const weeks: Week[] = rep.weeks;
          const href = `data:text/csv;charset=utf-8,${encodeURIComponent(csv(weeks))}`;
          return (
            <section className="mbm-glass sp-panel sp-results" aria-labelledby="spr-h">
              <div className="sp-head">
                <div>
                  <p className="sp-eyebrow">90-day sprint · from {short(d.sprint.startDate)}</p>
                  <h2 id="spr-h">{d.frozen ? 'Final report' : `Results · day ${d.sprint.day}`}</h2>
                </div>
                <a className="mbm-btn" href="/app/overview">Back to Today</a>
              </div>
              {d.frozen ? <p className="sp-muted" role="status">Frozen {new Date(d.frozenAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}. {d.correctionMinor ? `Later payment corrections for the sprint window: ${usd(d.correctionMinor)} (not included above).` : 'No later payment corrections.'}</p> : null}

              <h3 className="sp-h3">Cash milestones</h3>
              <ul className="sp-counts sp-miles" aria-label="Cash milestones">
                {rep.milestones.map((m: any) => (
                  <li key={m.day}>
                    <b>{usd(m.cumulativeMinor)}</b>
                    <span>Day {m.day} goal {usd(m.targetMinor)} · {m.met === null ? 'in progress' : m.met ? 'met' : 'missed'}</span>
                  </li>
                ))}
              </ul>

              <article className="sp-next" aria-labelledby="spr-coach">
                <p className="sp-eyebrow">One recommendation · {rep.coaching.basis}</p>
                <h3 id="spr-coach">{rep.coaching.text}</h3>
                <p className="sp-muted">{rep.coaching.denominator ? `Out of ${rep.coaching.denominator} businesses reached for the first time${rep.coaching.metric ? `; ${rep.coaching.metric} ${rep.coaching.rate}%` : ''}.` : ''} As of {new Date(rep.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}. Nothing changes until you change it.</p>
                {rep.coaching.warning ? <p className="sp-warn" role="note">{rep.coaching.warning}</p> : null}
              </article>

              <h3 className="sp-h3">By week</h3>
              <div className="sp-table-wrap" role="region" aria-label="Weekly results" tabIndex={0}>
                <table className="sp-table">
                  <caption className="sp-muted">Each row is the businesses reached for the first time that week; later columns are what that same group has reached so far.</caption>
                  <thead><tr><th scope="col">Week</th><th scope="col">Lane</th>{STAGES.map(([k, t]) => <th key={k} scope="col">{t}</th>)}<th scope="col">Cash</th></tr></thead>
                  <tbody>
                    {weeks.flatMap((w) => (['quick_wins', 'growth'] as const).map((lane, i) => {
                      const f = w.lanes[lane];
                      return (
                        <tr key={`${w.week}-${lane}`} className={i === 0 ? 'sp-wk' : ''}>
                          {i === 0 ? <th scope="rowgroup" rowSpan={2}>{w.week}<span className="sp-muted"> {short(w.from)}–{short(w.to)}{w.complete ? '' : ' · running'}</span></th> : null}
                          <td>{lane === 'quick_wins' ? 'Quick Wins' : 'Growth'}</td>
                          {STAGES.map(([k]) => <td key={k}>{f[k]}{k !== 'contacted' && f.contacted ? <span className="sp-muted"> {pct(f[k], f.contacted)}</span> : null}</td>)}
                          {i === 0 ? <td rowSpan={2}>{usd(w.netMinor)}</td> : null}
                        </tr>
                      );
                    }))}
                  </tbody>
                </table>
              </div>
              {/* Phones: one card per week (the wide table needs a computer or iPad). */}
              <ol className="sp-weeks" aria-label="Weekly results">
                {weeks.map((w) => (
                  <li key={w.week}>
                    <p className="sp-wk-h"><b>Week {w.week}</b> <span className="sp-muted">{short(w.from)}–{short(w.to)}{w.complete ? '' : ' · running'} · {usd(w.netMinor)}</span></p>
                    {(['quick_wins', 'growth'] as const).map((lane) => {
                      const f = w.lanes[lane];
                      return (
                        <dl key={lane} aria-label={lane === 'quick_wins' ? 'Quick Wins' : 'Growth'}>
                          <dt>{lane === 'quick_wins' ? 'Quick Wins' : 'Growth'}</dt>
                          <dd>{STAGES.map(([k, t]) => <span key={k}>{t} <b>{f[k]}</b>{k !== 'contacted' && f.contacted ? ` (${pct(f[k], f.contacted)})` : ''}</span>)}</dd>
                        </dl>
                      );
                    })}
                  </li>
                ))}
              </ol>
              <div className="sp-row"><a className="mbm-btn" href={href} download={`sprint-${d.sprint.startDate}.csv`}>Download CSV</a></div>
              <ul className="sp-notes">{rep.notes.map((n: string) => <li key={n} className="sp-muted">{n}</li>)}</ul>
            </section>
          );
        }}
      </View>
    </div>
  );
}
