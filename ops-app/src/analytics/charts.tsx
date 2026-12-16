import { useId, useState, type ReactNode } from 'react';
import { navigate } from '../lib';
import './analytics.css';

// Shared pieces for Analytics and Billing (master brief §11, §12): section
// tabs, the period filter, a titled panel, honest "Not available" figures,
// a toggle switch, and bar charts that always carry a table view.
//
// Chart colors (validated with the dataviz palette checker on white):
// series 1 dark #1c1c1e (#90; was gold), series 2 blue #257de0. Values and labels use the
// text inks, never the series color.

export const pct = (r: { rate: number | null } | null | undefined) => (r && r.rate !== null ? `${r.rate}%` : '—');
export const ofText = (r: { count: number; denominator: number; denominator_name: string }) => `${r.count} of ${r.denominator} ${r.denominator_name}`;

export function Tabs({ base, tabs, current }: { base: string; tabs: Array<{ key: string; label: string }>; current: string }) {
  return (
    <nav className="an-tabs" aria-label="Sections of this page">
      {tabs.map((t, i) => {
        const href = i === 0 ? base : `${base}/${t.key}`;
        return (
          <a key={t.key} href={href} aria-current={t.key === current ? 'page' : undefined}
            onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); navigate(href); }}>{t.label}</a>
        );
      })}
    </nav>
  );
}

export interface PeriodValue { days: '7' | '30' | '90' | 'custom'; from: string; to: string }
export const periodQuery = (p: PeriodValue) => (p.days === 'custom' ? `days=custom&from=${p.from}&to=${p.to}` : `days=${p.days}`);

export function PeriodFilter({ value, onChange, children }: { value: PeriodValue; onChange: (p: PeriodValue) => void; children?: ReactNode }) {
  const [draft, setDraft] = useState({ from: value.from, to: value.to });
  const opts: Array<[PeriodValue['days'], string]> = [['7', '7 days'], ['30', '30 days'], ['90', '90 days'], ['custom', 'Custom']];
  return (
    <div className="an-filter">
      <div className="an-seg" role="group" aria-label="Period">
        {opts.map(([k, l]) => (
          <button key={k} type="button" aria-pressed={value.days === k} onClick={() => onChange({ ...value, days: k })}>{l}</button>
        ))}
      </div>
      {value.days === 'custom' ? (
        <form className="an-custom" onSubmit={(e) => { e.preventDefault(); onChange({ days: 'custom', ...draft }); }}>
          <label>From <input type="date" required value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} /></label>
          <label>To <input type="date" required value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} /></label>
          <button type="submit" className="secondary sm">Apply</button>
        </form>
      ) : null}
      {children}
    </div>
  );
}

export function usePeriod(initial: PeriodValue['days'] = '30') {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return useState<PeriodValue>(() => ({ days: initial, from: iso(new Date(Date.now() - 29 * 86_400_000)), to: iso(new Date()) }));
}

export function PeriodNote({ period, extra }: { period: { label: string; timezone: string; fromDate: string; toDate: string }; extra?: ReactNode }) {
  return <p className="an-note">{period.label} ({period.fromDate} to {period.toDate}, {period.timezone}).{extra ? <> {extra}</> : null}</p>;
}

export function Panel({ title, support, children, wide, id }: { title: string; support?: ReactNode; children: ReactNode; wide?: boolean; id?: string }) {
  const auto = useId();
  const hid = id ?? auto;
  return (
    <section className={`an-card${wide ? ' wide' : ''}`} aria-labelledby={hid}>
      <h2 id={hid}>{title}</h2>
      {support ? <p className="an-support">{support}</p> : null}
      <div className="an-body">{children}</div>
    </section>
  );
}

/** A figure that may be unavailable: the value, or "Not available" and why. */
export function Fig({ f, fmt }: { f: { value: number | null; reason?: string }; fmt: (n: number) => string }) {
  return f.value === null ? <span className="an-na">Not available<span className="an-why"> · {f.reason}</span></span> : <>{fmt(f.value)}</>;
}

/** Key facts as divided rows (a list, not a grid of boxes). */
export function Facts({ rows }: { rows: Array<[ReactNode, ReactNode, ReactNode?]> }) {
  return (
    <dl className="an-facts">
      {rows.map(([k, v, sub], i) => (
        <div key={i}><dt>{k}</dt><dd>{v}{sub ? <span className="an-sub">{sub}</span> : null}</dd></div>
      ))}
    </dl>
  );
}

export function Switch({ checked, label, onChange, disabled }: { checked: boolean; label: string; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} className="an-switch" disabled={disabled} onClick={() => onChange(!checked)}>
      <span className="an-track" aria-hidden="true"><span className="an-thumb" /></span>
      <span className="an-switch-label">{label}</span>
    </button>
  );
}

export interface Bar { label: string; value: number; display: string; note?: string }
/** Horizontal bars with a caption and a table view. Negative values draw
 *  from the same baseline in the second color, with the sign in the label. */
export function Bars({ caption, rows, columns, empty }: { caption: string; rows: Bar[]; columns: [string, string]; empty?: string }) {
  if (!rows.length) return <p className="an-empty">{empty ?? 'Nothing to show for this period.'}</p>;
  const max = Math.max(...rows.map((r) => Math.abs(r.value)), 0);
  return (
    <figure className="an-fig">
      <figcaption>{caption}</figcaption>
      <div className="an-bars" aria-hidden="true">
        {rows.map((r, i) => (
          <div className="an-bar-row" key={`${r.label}-${i}`} title={`${r.label}: ${r.display}${r.note ? ` (${r.note})` : ''}`}>
            <span className="an-bar-label">{r.label}</span>
            <span className="an-bar-track"><span className={`an-bar${r.value < 0 ? ' neg' : ''}`} style={{ width: max ? `${Math.max(Math.abs(r.value) / max * 100, r.value ? 1.5 : 0)}%` : '0%' }} /></span>
            <span className="an-bar-value">{r.display}{r.note ? <span className="an-sub"> {r.note}</span> : null}</span>
          </div>
        ))}
      </div>
      <TableView caption={caption} head={columns} rows={rows.map((r) => [r.label, `${r.display}${r.note ? ` (${r.note})` : ''}`])} />
    </figure>
  );
}

/** Paired bars (two series per row) with a legend and a table view. */
export function PairBars({ caption, series, rows, empty }: { caption: string; series: [string, string]; rows: Array<{ label: string; a: number | null; b: number | null; fa: string; fb: string }>; empty?: string }) {
  if (!rows.length) return <p className="an-empty">{empty ?? 'Nothing to show.'}</p>;
  const max = Math.max(...rows.flatMap((r) => [Math.abs(r.a ?? 0), Math.abs(r.b ?? 0)]), 0);
  const w = (v: number | null) => (v === null || !max ? '0%' : `${Math.max(Math.abs(v) / max * 100, v ? 1.5 : 0)}%`);
  return (
    <figure className="an-fig">
      <figcaption>{caption}</figcaption>
      <p className="an-legend" aria-hidden="true"><span className="an-key s1" /> {series[0]} <span className="an-key s2" /> {series[1]}</p>
      <div className="an-bars" aria-hidden="true">
        {rows.map((r) => (
          <div className="an-bar-row pair" key={r.label} title={`${r.label}: ${series[0]} ${r.fa}, ${series[1]} ${r.fb}`}>
            <span className="an-bar-label">{r.label}</span>
            <span className="an-bar-track two">
              <span className="an-bar s1" style={{ width: w(r.a) }} />
              <span className="an-bar s2" style={{ width: w(r.b) }} />
            </span>
            <span className="an-bar-value">{r.fa}<br />{r.fb}</span>
          </div>
        ))}
      </div>
      <TableView caption={caption} head={['', series[0], series[1]]} rows={rows.map((r) => [r.label, r.fa, r.fb])} />
    </figure>
  );
}

function TableView({ caption, head, rows }: { caption: string; head: string[]; rows: ReactNode[][] }) {
  return (
    <details className="an-table-view">
      <summary>Show as table</summary>
      <div className="table-wrap">
        <table>
          <caption className="mbm-visually-hidden">{caption}</caption>
          <thead><tr>{head.map((h, i) => <th key={i} scope="col">{h || 'Item'}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => (j === 0 ? <th key={j} scope="row">{c}</th> : <td key={j}>{c}</td>))}</tr>)}</tbody>
        </table>
      </div>
    </details>
  );
}
