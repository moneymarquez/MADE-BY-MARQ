import { useState, type FormEvent } from 'react';
import { post, shortDateOr, useAction, useAsk } from './api';
import { badgeClass, fromMinor, isHttps, lines, toMinor, usd, type Any } from './util';

// Strategy: objectives, audiences, motivations, offers, destination and
// test hypotheses. Every save is a new version; the owner or a manager
// approves it.

function List({ items }: { items: string[] }) {
  return items.length ? <ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul> : <span className="ws-muted">None yet</span>;
}

export function StrategyTab({ d, reload }: { d: Any; reload: () => void }) {
  const s = d.strategy.current;
  const [editing, setEditing] = useState(false);
  const a = useAction();
  const q = useAsk();
  const base = `/api/studio-tools/marketing/projects/${d.project.id}/strategy`;
  const decide = async (approve: boolean) => {
    let note: string | null = null;
    if (!approve) {
      const v = await q.ask({ title: `Request changes to version ${s.version}`, fields: [{ name: 'note', label: 'What should change?', type: 'textarea', required: true }], confirmLabel: 'Request changes' });
      if (!v) return;
      note = String(v.note);
    }
    await a.run(() => post(`${base}/${s.version}/decide`, { approve, note }), approve ? `Version ${s.version} approved.` : 'Changes requested.');
    reload();
  };
  if (editing || !s) {
    return <StrategyForm d={d} onDone={() => { setEditing(false); reload(); }} onCancel={s ? () => setEditing(false) : undefined} />;
  }
  return (
    <>
      <div className="mk-head">
        <h3>Strategy version {s.version}</h3>
        <span className={badgeClass(s.status)}>{s.status === 'submitted' ? 'Waiting for approval' : s.status.replace(/_/g, ' ')}</span>
      </div>
      <p className="ws-note">{s.changeSummary} · {s.createdBy ?? 'Someone'} · {shortDateOr(s.createdAt)}{s.decidedBy ? ` · ${s.status === 'approved' ? 'Approved' : 'Decided'} by ${s.decidedBy} ${shortDateOr(s.decidedAt)}` : ''}</p>
      {s.decisionNote ? <p className="mk-quote">{s.decisionNote}</p> : null}
      {d.strategy.approved && d.strategy.approved.version !== s.version ? <p className="ws-note">Version {d.strategy.approved.version} stays the approved strategy until this one is approved.</p> : null}
      <dl className="mk-dl ws-card" style={{ marginTop: 12 }}>
        <dt>Objectives</dt><dd><List items={s.objectives} /></dd>
        <dt>Audiences</dt><dd>{s.audiences.length ? <ul>{s.audiences.map((x: Any, i: number) => <li key={i}><b>{x.name}</b>{x.description ? ` — ${x.description}` : ''}</li>)}</ul> : <span className="ws-muted">None yet</span>}</dd>
        <dt>Motivations</dt><dd><List items={s.motivations} /></dd>
        <dt>Offers</dt><dd><List items={s.offers} /></dd>
        <dt>Destination</dt><dd>{s.destinationUrl ? <a href={s.destinationUrl} target="_blank" rel="noreferrer noopener">{s.destinationUrl}</a> : <span className="ws-muted">Not set</span>}{s.destinationNote ? <> — {s.destinationNote}</> : null}</dd>
        <dt>Test hypotheses</dt><dd>{s.hypotheses.length ? <ul>{s.hypotheses.map((x: Any, i: number) => <li key={i}>{x.hypothesis}{x.metric ? ` (measure: ${x.metric})` : ''}</li>)}</ul> : <span className="ws-muted">None yet</span>}</dd>
        <dt>Target cost per lead</dt><dd>{s.targetCplMinor ? usd(s.targetCplMinor) : <span className="ws-muted">Not set</span>}</dd>
      </dl>
      <div className="ws-actions">
        <button type="button" className="secondary" onClick={() => setEditing(true)}>Edit as a new version</button>
        {s.status === 'draft' ? <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(() => post(`${base}/${s.version}/submit`, {}), 'Submitted for approval.').then(reload)}>Submit for approval</button> : null}
        {d.can.decide && (s.status === 'draft' || s.status === 'submitted') ? <>
          <button type="button" disabled={a.busy} onClick={() => void decide(true)}>Approve version {s.version}</button>
          <button type="button" className="secondary" disabled={a.busy} onClick={() => void decide(false)}>Request changes</button>
        </> : null}
      </div>
      {!d.can.decide && (s.status === 'draft' || s.status === 'submitted') ? <p className="ws-note">The owner or a manager approves the strategy.</p> : null}
      {a.node}{q.node}
      {d.strategy.versions.length > 1 ? (
        <details className="ws-section">
          <summary>Version history ({d.strategy.versions.length})</summary>
          <ul className="ws-rows">
            {d.strategy.versions.map((v: Any) => <li key={v.version}><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">Version {v.version} · {v.status.replace(/_/g, ' ')}</span><span className="ws-row-support">{v.changeSummary} · {v.createdBy ?? ''} {shortDateOr(v.createdAt)}{v.decisionNote ? ` · “${v.decisionNote}”` : ''}</span></span></div></li>)}
          </ul>
        </details>
      ) : null}
    </>
  );
}

function StrategyForm({ d, onDone, onCancel }: { d: Any; onDone: () => void; onCancel?: () => void }) {
  const s = d.strategy.current;
  const [f, setF] = useState({
    objectives: (s?.objectives ?? []).join('\n'),
    audiences: (s?.audiences ?? []).map((x: Any) => (x.description ? `${x.name} — ${x.description}` : x.name)).join('\n'),
    motivations: (s?.motivations ?? []).join('\n'), offers: (s?.offers ?? []).join('\n'),
    destinationUrl: s?.destinationUrl ?? '', destinationNote: s?.destinationNote ?? '',
    hypotheses: (s?.hypotheses ?? []).map((x: Any) => (x.metric ? `${x.hypothesis} | ${x.metric}` : x.hypothesis)).join('\n'),
    target: fromMinor(s?.targetCplMinor), changeSummary: '',
  });
  const a = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const target = toMinor(f.target);
  const urlOk = !f.destinationUrl.trim() || isHttps(f.destinationUrl);
  const valid = lines(f.objectives).length > 0 && f.changeSummary.trim() && !Number.isNaN(target) && urlOk;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    void a.run(() => post(`/api/studio-tools/marketing/projects/${d.project.id}/strategy`, {
      basedOnVersion: s?.version ?? 0,
      objectives: lines(f.objectives),
      audiences: lines(f.audiences).map((x) => { const [name, ...rest] = x.split(/\s+[—-]\s+/); return { name: name.slice(0, 120), description: rest.join(' — ').slice(0, 1000) }; }),
      motivations: lines(f.motivations), offers: lines(f.offers),
      destinationUrl: f.destinationUrl.trim() || null, destinationNote: f.destinationNote.trim() || null,
      hypotheses: lines(f.hypotheses).map((x) => { const [h, m] = x.split('|'); return { hypothesis: h.trim(), metric: m?.trim() || null }; }),
      targetCplMinor: target, changeSummary: f.changeSummary.trim(),
    })).then((r) => { if (r) onDone(); });
  };
  return (
    <form className="mk-form ws-card" onSubmit={submit} aria-labelledby="mk-sf">
      <h3 id="mk-sf" className="ws-h3">{s ? `New version (from version ${s.version})` : 'Write the strategy'}</h3>
      <p className="ws-note" style={{ marginTop: 0 }}>One item per line. Saving creates a new draft version; the owner or a manager approves it.</p>
      <label className="ws-field">Objectives (at least one)<textarea rows={3} value={f.objectives} onChange={set('objectives')} required /></label>
      <label className="ws-field">Audiences (name — description)<textarea rows={3} value={f.audiences} onChange={set('audiences')} /></label>
      <div className="two">
        <label className="ws-field">Motivations<textarea rows={3} value={f.motivations} onChange={set('motivations')} /></label>
        <label className="ws-field">Offers<textarea rows={3} value={f.offers} onChange={set('offers')} /></label>
      </div>
      <div className="two">
        <label className="ws-field">Destination (https:// landing page)<input type="url" value={f.destinationUrl} onChange={set('destinationUrl')} aria-invalid={!urlOk} /></label>
        <label className="ws-field">Destination note<input value={f.destinationNote} onChange={set('destinationNote')} maxLength={500} /></label>
      </div>
      <label className="ws-field">Test hypotheses (hypothesis | what to measure)<textarea rows={3} value={f.hypotheses} onChange={set('hypotheses')} /></label>
      <div className="two">
        <label className="ws-field">Target cost per lead in dollars (optional)<input inputMode="decimal" value={f.target} onChange={set('target')} aria-invalid={Number.isNaN(target)} /></label>
        <label className="ws-field">What changed (required)<input value={f.changeSummary} onChange={set('changeSummary')} maxLength={300} required /></label>
      </div>
      {!urlOk ? <p className="note err" role="alert">The destination must be an https:// link.</p> : null}
      <div className="ws-actions" style={{ marginTop: 0 }}>
        <button type="submit" disabled={a.busy || !valid}>Save version {(s?.version ?? 0) + 1}</button>
        {onCancel ? <button type="button" className="secondary" onClick={onCancel}>Cancel</button> : null}
      </div>
      {a.node}
    </form>
  );
}
