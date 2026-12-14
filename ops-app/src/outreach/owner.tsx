import { useState } from 'react';
import { Field, post, useAction } from '../lib';
import { useDialing } from './perm';

// #79: the owner behind a lead and the numbers that might reach them. Names
// come from the business's own pages or its Google profile, always with the
// source; nothing is guessed. Owner cells are looked up by hand on
// TruePeopleSearch (opened in a new tab, never fetched or scraped) and pasted
// here. Nothing on this screen dials, texts or sends anything.

/* eslint-disable @typescript-eslint/no-explicit-any */
const CONF: Record<string, string> = { high: 'high confidence', medium: 'medium confidence', low: 'low confidence' };
export const PHONE_STATUS: Record<string, string> = { unconfirmed: 'Unconfirmed', confirmed: 'Confirmed owner', bad: 'Bad number' };
const BAD: Record<string, string> = { wrong_person: 'wrong person', disconnected: 'disconnected' };

/** "Owner: Maria Lopez, founder · Business website ↗ · high confidence", or "Owner unknown". */
export function OwnerLine({ o, compact = false }: { o: any; compact?: boolean }) {
  if (!o?.known) return <p className="small or-owner"><strong>Owner:</strong> <span className="or-muted">Owner unknown</span></p>;
  return (
    <p className="small or-owner">
      <strong>Owner:</strong> {o.label}
      {o.sourceLabel ? <> · {o.source_url ? <a href={o.source_url} target="_blank" rel="noopener noreferrer">{o.sourceLabel} ↗</a> : o.sourceLabel}</> : null}
      {o.confidence ? <> · <span className={`or-conf ${o.confidence}`}>{CONF[o.confidence]}</span></> : null}
      {!compact && o.others?.length ? <span className="or-muted"> · the site also names {o.others.join(', ')}</span> : null}
    </p>
  );
}

function StatusPill({ p }: { p: any }) {
  return (
    <>
      <span className={`or-pill ${p.status === 'confirmed' ? 'green' : p.status === 'bad' ? 'red' : ''}`}>{PHONE_STATUS[p.status]}{p.status === 'bad' && p.bad_reason ? `: ${BAD[p.bad_reason]}` : ''}</span>
      {p.dnc ? <span className="or-pill red" title={p.dnc_source === 'registry' ? 'On the National Do Not Call Registry file you imported' : 'Marked Do Not Call by your team'}>Do Not Call{p.dnc_override_reason ? ' · owner allowed' : ''}</span> : null}
    </>
  );
}

/** Call screen: owner, the TruePeopleSearch button, pasted owner cells and
 *  the numbers found on the business's pages, each with its status. */
export function OwnerPanel({ d, onChanged, dialed, onDial }: { d: any; onChanged: () => void; dialed: string | null; onDial: (id: string | null) => void }) {
  const o = d.owner;
  const dial = useDialing();
  const a = useAction();
  const [cell, setCell] = useState('');
  const [override, setOverride] = useState<{ id: string; reason: string } | null>(null);
  const opp = d.opportunity.id;
  const phones: any[] = d.owner_phones ?? [];
  const add = () => void a.run(async () => {
    const r = await post<{ fromListed?: boolean }>(`/api/lie/opportunities/${opp}/owner-phones`, { phone: cell });
    setCell(''); onChanged();
    return r;
  }, (r) => (r?.fromListed ? 'That number was listed on their site; it is now an owner cell, still unconfirmed.' : 'Saved as unconfirmed. Confirm it after you reach the owner.'));
  const canMark = dial.role === 'owner' || dial.role === 'manager';
  const mark = (id: string, on: boolean) => void a.run(async () => { await post(`/api/lie/opportunities/${opp}/owner-phones/${id}/dnc`, { on }); if (on && dialed === id) onDial(null); onChanged(); },
    on ? 'Marked Do Not Call. Calling it is blocked.' : 'Do Not Call mark removed.');
  const status = (id: string, result: string, ok: string) => void a.run(async () => { await post(`/api/lie/opportunities/${opp}/owner-phones/${id}/status`, { result }); if (result !== 'reached_owner' && dialed === id) onDial(null); onChanged(); }, ok);
  const allow = () => override && void a.run(async () => { await post(`/api/lie/opportunities/${opp}/owner-phones/${override.id}/dnc-override`, { reason: override.reason }); setOverride(null); onChanged(); }, 'Allowed. The reason is saved in the audit log.');
  return (
    <section className="or-sec or-ownerp" aria-labelledby="own-h">
      <h3 id="own-h">Owner</h3>
      <OwnerLine o={o} />
      {o?.evidence ? <p className="or-muted small">Found: {o.evidence}</p> : null}
      {o?.lookupUrl ? (
        <p><a className="button secondary sm" href={o.lookupUrl} target="_blank" rel="noopener noreferrer">Find owner phone ↗</a>
          <span className="or-muted small"> Opens TruePeopleSearch for {o.name}{d.header.town ? `, ${d.header.town}` : ''}{d.header.state ? `, ${d.header.state}` : ''}. Copy a number you trust into Owner cell.</span></p>
      ) : <p className="or-muted small">{o?.known ? 'Add the town and state to look up the owner.' : 'No owner name yet, so there is nothing to look up. Ask for the owner by name when you call.'}</p>}
      <div className="or-cellrow">
        <Field label="Owner cell"><input type="tel" inputMode="tel" autoComplete="off" value={cell} placeholder="(480) 555-0100" onChange={(e) => setCell(e.target.value)} /></Field>
        <button type="button" className="secondary" disabled={a.busy || cell.replace(/\D/g, '').length < 10} onClick={add}>Add number</button>
      </div>
      {phones.length ? (
        <ul className="or-phones" aria-label="Other numbers for this business">
          {phones.map((p) => (
            <li key={p.id} className={p.callable ? '' : 'blocked'}>
              <div className="or-phone-top">
                <strong>{p.phone_display}</strong> <StatusPill p={p} />
              </div>
              <p className="or-muted small">{p.kind === 'owner_cell' ? `Owner cell · added by ${p.added_by_name ?? 'a team member'}` : p.label}
                {p.source_url ? <> · <a href={p.source_url} target="_blank" rel="noopener noreferrer">source ↗</a></> : null}</p>
              {p.callable ? (
                <div className="or-phone-actions">
                  <a className={`button sm${dialed === p.id ? '' : ' secondary'}`} href={`tel:${p.phone_e164}`} onClick={() => onDial(p.id)}>Call</a>
                  <button type="button" className="secondary sm" disabled={a.busy} onClick={() => status(p.id, 'reached_owner', 'Confirmed: this number reaches the owner.')}>Reached owner</button>
                  <button type="button" className="secondary sm" disabled={a.busy} onClick={() => status(p.id, 'wrong_person', 'Marked wrong person. It is hidden from calling.')}>Wrong person</button>
                  <button type="button" className="secondary sm" disabled={a.busy} onClick={() => status(p.id, 'disconnected', 'Marked disconnected. It is hidden from calling.')}>Disconnected</button>
                  {canMark && !p.dnc ? <button type="button" className="link" disabled={a.busy} onClick={() => mark(p.id, true)}>Mark Do Not Call</button> : null}
                </div>
              ) : p.blocked_reason === 'dnc' ? (
                <div className="or-phone-actions">
                  <p className="small" role="note">{p.dnc_source === 'manual' ? 'Marked Do Not Call by your team' : 'On the Do Not Call list'}: calling is blocked.</p>
                  {canMark && p.dnc_source === 'manual' ? <button type="button" className="link" disabled={a.busy} onClick={() => mark(p.id, false)}>Remove Do Not Call mark</button> : null}
                  {dial.role === 'owner' ? (override && override.id === p.id ? (
                    <div className="or-cellrow">
                      <Field label="Why calling is allowed"><input value={override.reason} onChange={(e) => setOverride({ id: p.id, reason: e.target.value })} placeholder="e.g. written permission on file" /></Field>
                      <button type="button" disabled={a.busy || override.reason.trim().length < 3} onClick={allow}>Allow calls</button>
                    </div>
                  ) : <button type="button" className="secondary sm" onClick={() => setOverride({ id: p.id, reason: '' })}>Override (owner)</button>) : <p className="or-muted small">Only the owner can allow it, with a reason.</p>}
                </div>
              ) : (
                <div className="or-phone-actions">
                  <p className="or-muted small">Hidden from calling.</p>
                  <button type="button" className="link" disabled={a.busy} onClick={() => status(p.id, 'unconfirmed', 'Back to unconfirmed.')}>Undo</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {a.node}
    </section>
  );
}

/** Owner only: import National Do Not Call Registry area-code files (free
 *  for up to five area codes with a registry account). Big files go up in
 *  chunks of whole lines under one import. */
export function DncImport({ status, onDone }: { status: any; onDone: () => void }) {
  const a = useAction();
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const run = () => file && void a.run(async () => {
    const text = await file.text();
    const CHUNK = 5_000_000;
    let importId: string | null = null;
    let last: any = null;
    for (let at = 0; at < text.length;) {
      let end = Math.min(text.length, at + CHUNK);
      if (end < text.length) { const nl = text.lastIndexOf('\n', end); if (nl > at) end = nl + 1; }
      setProgress(`Uploading ${Math.round((end / text.length) * 100)}%`);
      last = await post('/api/lie/dnc/import', { fileName: file.name.slice(0, 200), csv: text.slice(at, end), importId });
      importId = last.id;
      at = end;
    }
    setProgress(null); setFile(null); onDone();
    return last;
  }, 'Imported. Matching personal cells are now blocked from calling.');
  return (
    <details className="or-card or-more">
      <summary><strong>Do Not Call list</strong> <span className="or-muted small">{status?.areas?.length ? `${status.areas.map((x: any) => x.area_code).join(', ')} imported` : 'no area codes imported yet'}</span></summary>
      <p className="small">Download the area-code files for the area codes you call from the National Do Not Call Registry (free for up to five area codes), then import them here. Owner cells on the list are blocked from calling unless you allow one with a reason. Re-import every 31 days to stay current.</p>
      {status?.areas?.length ? <ul className="or-plain small">{status.areas.map((x: any) => <li key={x.area_code}>{x.area_code}: {Number(x.numbers).toLocaleString()} numbers</li>)}</ul> : null}
      {status?.imports?.[0] ? <p className="or-muted small">Last import: {status.imports[0].file_name ?? 'file'} · {new Date(status.imports[0].created_at).toLocaleDateString()}</p> : null}
      <div className="or-cellrow">
        <Field label="Registry file (.txt or .csv)"><input type="file" accept=".txt,.csv,text/plain,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        <button type="button" disabled={!file || a.busy} onClick={run}>Import</button>
      </div>
      {progress ? <p className="or-muted small" role="status">{progress}</p> : null}
      {a.node}
    </details>
  );
}
