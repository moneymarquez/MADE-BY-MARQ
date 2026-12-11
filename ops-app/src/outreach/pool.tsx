import { useState } from 'react';
import { Badge, Field, View, get, label, navigate, patch, post, useAction, useResource } from '../lib';
import { lieStore, SESSION_KEY } from '../lie';
import { IntelCard } from './intel';
import { Crumbs } from './ui';
import { Locked, useDialing } from './perm';

// The Lead Pool (master brief §4): every searched business, deduplicated,
// with filters, individual or batch selection, custom neighborhoods
// (assign or move) and "Continue calling" per neighborhood. A lead another
// caller holds is marked and cannot be added to your session.

/* eslint-disable @typescript-eslint/no-explicit-any */
const key = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

async function startCalling(ids: string[]) {
  const s = await post('/api/lie/sessions', { opportunityIds: ids.slice(0, 30), idempotencyKey: key() });
  lieStore.set(SESSION_KEY, s.id);
  navigate(`/app/outreach/call/${s.id}`);
  return s;
}

export function LeadPool({ embedded = false }: { embedded?: boolean }) {
  const dial = useDialing();
  const [f, setF] = useState({ state: '', county: '', city: '', industry: '', status: 'callable', neighborhoodId: '', q: '' });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  // MB-13.14: the shared pool needs Business intelligence and the shared
  // pool scope; a neighborhood view needs the neighborhoods scope.
  const intel = dial.can('business_intelligence');
  const listable = intel && (f.neighborhoodId ? dial.scope('neighborhoods') : dial.scope('shared_pool'));
  const canAssign = dial.can('assign_leads') && dial.scope('neighborhoods');
  const canCall = dial.can('log_follow_ups');
  const [r, reload] = useResource<any>(listable ? `/api/lie/pool?${qs}` : null);
  const [hoods, reloadHoods] = useResource<any[]>('/api/lie/neighborhoods');
  const [cat] = useResource<any>('/api/lie/catalog');
  const [picked, setPicked] = useState<string[]>([]);
  const [target, setTarget] = useState('');
  const a = useAction();
  const set = (p: Partial<typeof f>) => { setF({ ...f, ...p }); setPicked([]); };
  const rows: any[] = r.state === 'ready' ? r.data.rows : [];
  const byBiz = (ids: string[]) => rows.filter((x) => ids.includes(x.opportunity_id)).map((x) => x.business_id);
  const assign = (move: boolean) => void a.run(async () => {
    const x = await post(`/api/lie/neighborhoods/${target}/members`, { businessIds: byBiz(picked), fromNeighborhoodId: move ? f.neighborhoodId : null });
    reload(); reloadHoods(); setPicked([]);
    return x;
  }, (x: any) => `${move ? 'Moved' : 'Added'} ${picked.length} ${picked.length === 1 ? 'business' : 'businesses'}${x.changed < picked.length && !move ? ` (${picked.length - x.changed} were already there)` : ''}.`);
  const remove = () => void a.run(async () => { await post(`/api/lie/neighborhoods/${f.neighborhoodId}/members`, { businessIds: byBiz(picked), remove: true }); reload(); reloadHoods(); setPicked([]); }, 'Removed from the neighborhood.');
  const callable = rows.filter((x) => picked.includes(x.opportunity_id) && !x.leased_by_other && ['qualified', 'no_answer', 'voicemail', 'gatekeeper'].includes(x.status));
  const states: string[] = cat.state === 'ready' ? Object.keys(cat.data.places) : [];
  return (
    <div className="or">
      {!embedded ? <Crumbs items={[['Outreach', '/app/outreach'], ['Find leads', '/app/outreach/find'], ['Lead Pool', null]]} /> : null}
      <div className="or-pool">
        <section className="or-card" aria-labelledby="pool-h">
          <h2 id="pool-h" className="or-h2">Lead Pool</h2>
          <form className="or-filters" onSubmit={(e) => e.preventDefault()} aria-label="Lead Pool filters">
            <Field label="Search name"><input value={f.q} onChange={(e) => set({ q: e.target.value })} /></Field>
            <Field label="State"><select value={f.state} onChange={(e) => set({ state: e.target.value })}><option value="">Any</option>{states.map((s) => <option key={s}>{s}</option>)}</select></Field>
            <Field label="County"><input value={f.county} onChange={(e) => set({ county: e.target.value })} placeholder="Salt Lake" /></Field>
            <Field label="City"><input value={f.city} onChange={(e) => set({ city: e.target.value })} /></Field>
            <Field label="Industry"><select value={f.industry} onChange={(e) => set({ industry: e.target.value })}><option value="">Any</option>{cat.state === 'ready' ? cat.data.industries.map((i: any) => <option key={i.key} value={i.key}>{i.label}</option>) : null}</select></Field>
            <Field label="Status"><select value={f.status} onChange={(e) => set({ status: e.target.value })}><option value="callable">Ready to call</option><option value="follow_up">In follow-up</option><option value="closed">Closed</option><option value="all">All</option></select></Field>
            <Field label="Neighborhood"><select value={f.neighborhoodId} onChange={(e) => set({ neighborhoodId: e.target.value })}><option value="">Any</option>{hoods.state === 'ready' ? hoods.data.map((n) => <option key={n.id} value={n.id}>{n.name}</option>) : null}</select></Field>
          </form>
          {!listable ? (
            !intel ? <Locked need="business_intelligence" what="The Lead Pool" />
              : f.neighborhoodId ? <Locked need="neighborhoods" what="Working a neighborhood" />
                : <Locked need="shared_pool" what="The shared Lead Pool">{dial.scope('neighborhoods') ? <p>You can still open one of your neighborhoods with the Neighborhood filter.</p> : null}</Locked>
          ) : <>
          <div className="or-batch" role="group" aria-label="Selected businesses">
            <span>{picked.length} selected</span>
            <select aria-label="Neighborhood for the selection" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Choose a neighborhood</option>
              {hoods.state === 'ready' ? hoods.data.filter((n) => n.id !== f.neighborhoodId).map((n) => <option key={n.id} value={n.id}>{n.name}</option>) : null}
            </select>
            {canAssign ? <>
              <button type="button" className="secondary sm" disabled={a.busy || !picked.length || !target} onClick={() => assign(false)}>Add</button>
              {f.neighborhoodId ? <button type="button" className="secondary sm" disabled={a.busy || !picked.length || !target} onClick={() => assign(true)}>Move</button> : null}
              {f.neighborhoodId ? <button type="button" className="secondary sm" disabled={a.busy || !picked.length} onClick={remove}>Remove</button> : null}
            </> : null}
            {canCall ? <button type="button" className="sm" disabled={a.busy || !callable.length} onClick={() => void a.run(() => startCalling(callable.map((x) => x.opportunity_id)))}>Call {callable.length || ''} selected</button> : null}
          </div>
          {!canAssign ? <p className="or-muted small">Adding or moving businesses between neighborhoods: {dial.why(dial.can('assign_leads') ? 'neighborhoods' : 'assign_leads')}</p> : null}
          {!canCall ? <p className="or-muted small">Calling from the pool: {dial.why('log_follow_ups')}</p> : null}
          {a.node}
          <View r={r} retry={reload} loading="Loading the Lead Pool">
            {(d) => d.rows.length ? (
              <>
                <p className="or-muted small">{d.total.toLocaleString()} {d.total === 1 ? 'business' : 'businesses'}{d.total > d.rows.length ? `, showing the top ${d.rows.length} by evidence score` : ''}.
                  {' '}<button type="button" className="link" onClick={() => setPicked(picked.length ? [] : d.rows.map((x: any) => x.opportunity_id))}>{picked.length ? 'Clear selection' : 'Select all shown'}</button></p>
                <ul className="or-poollist">
                  {d.rows.map((x: any) => (
                    <li key={x.opportunity_id}>
                      <input type="checkbox" aria-label={`Select ${x.name}`} checked={picked.includes(x.opportunity_id)} onChange={() => setPicked(picked.includes(x.opportunity_id) ? picked.filter((y) => y !== x.opportunity_id) : [...picked, x.opportunity_id])} />
                      <div>
                        <IntelCard opp={x.opportunity_id} name={x.name} meta={`· ${[x.city, x.county ? `${x.county} County` : null, x.state].filter(Boolean).join(', ')} · ${label(x.industry ?? 'industry unknown')} · score ${x.score} (${x.findings} findings)`} />
                        <p className="small"><Badge v={x.status} />{x.leased_by_other ? <span className="or-pill warn">Another caller has it</span> : null}{!x.has_phone ? <span className="or-pill">No phone</span> : null}
                          {x.neighborhoods.length && hoods.state === 'ready' ? <span className="or-muted"> · {hoods.data.filter((n) => x.neighborhoods.includes(n.id)).map((n) => n.name).join(', ')}</span> : null}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            ) : <p className="or-muted">No businesses match. Change the filters or run a search in Find leads.</p>}
          </View>
          </>}
        </section>
        <Neighborhoods hoods={hoods} reload={() => { reloadHoods(); reload(); }} open={(id) => set({ neighborhoodId: id, status: 'all' })} states={states} industries={cat.state === 'ready' ? cat.data.industries : []}
          canCreate={canAssign} canWork={dial.scope('neighborhoods') && intel} canCall={canCall && dial.scope('neighborhoods')} />
      </div>
    </div>
  );
}

function Neighborhoods({ hoods, reload, open, states, industries, canCreate, canWork, canCall }: { hoods: any; reload: () => void; open: (id: string) => void; states: string[]; industries: any[]; canCreate: boolean; canWork: boolean; canCall: boolean }) {
  const a = useAction();
  const dial = useDialing();
  const [n, setN] = useState({ name: '', state: '', county: '', city: '', industry: '', strategy: '' });
  const create = () => void a.run(async () => {
    await post('/api/lie/neighborhoods', { name: n.name, state: n.state || null, county: n.county || null, city: n.city || null, industry: n.industry || null, strategy: n.strategy || null });
    setN({ name: '', state: '', county: '', city: '', industry: '', strategy: '' });
    reload();
  }, 'Neighborhood created. Select businesses in the pool and add them.');
  const cont = (id: string) => void a.run(async () => {
    const q = await get(`/api/lie/neighborhoods/${id}/queue`);
    if (!q.opportunityIds.length) throw new Error('Nothing left to call in this neighborhood.');
    return startCalling(q.opportunityIds);
  });
  return (
    <section className="or-card" aria-labelledby="nh-h">
      <h2 id="nh-h" className="or-h2">Neighborhoods</h2>
      <View r={hoods} retry={reload}>
        {(rows: any[]) => rows.length ? (
          <ul className="or-plain or-hoods">
            {rows.map((h) => (
              <li key={h.id}>
                <span><strong>{h.name}</strong><br /><span className="or-muted small">{[h.city, h.county ? `${h.county} County` : null, h.state, h.industry ? label(h.industry) : null].filter(Boolean).join(' · ') || 'Custom'}{h.strategy ? ` · ${h.strategy}` : ''}</span><br />
                  <span className="small">Called {h.called} of {h.businesses} · {h.callable} ready</span></span>
                <span className="or-mini">
                  {canWork ? <button type="button" className="secondary sm" onClick={() => open(h.id)}>Open</button> : null}
                  {canCall ? <button type="button" className="sm" disabled={a.busy || !h.callable} onClick={() => cont(h.id)}>Continue calling</button> : null}
                  {canCreate ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void a.run(async () => { await patch(`/api/lie/neighborhoods/${h.id}`, { archived: true }); reload(); }, 'Archived.')}>Archive</button> : null}
                </span>
              </li>
            ))}
          </ul>
        ) : <p className="or-muted">No neighborhoods yet.</p>}
      </View>
      {!canCall ? <p className="or-muted small">Calling a neighborhood: {dial.why(dial.can('log_follow_ups') ? 'neighborhoods' : 'log_follow_ups')}</p> : null}
      {!canCreate ? <Locked need={dial.can('assign_leads') ? 'neighborhoods' : 'assign_leads'} what="Creating neighborhoods" /> : <form className="or-newhood" onSubmit={(e) => { e.preventDefault(); create(); }} aria-label="New neighborhood">
        <h3>New neighborhood</h3>
        <Field label="Name"><input required value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} /></Field>
        <div className="or-dt">
          <Field label="State"><select value={n.state} onChange={(e) => setN({ ...n, state: e.target.value })}><option value="">Any</option>{states.map((s) => <option key={s}>{s}</option>)}</select></Field>
          <Field label="County"><input value={n.county} onChange={(e) => setN({ ...n, county: e.target.value })} /></Field>
          <Field label="City"><input value={n.city} onChange={(e) => setN({ ...n, city: e.target.value })} /></Field>
          <Field label="Industry"><select value={n.industry} onChange={(e) => setN({ ...n, industry: e.target.value })}><option value="">Any</option>{industries.map((i: any) => <option key={i.key} value={i.key}>{i.label}</option>)}</select></Field>
        </div>
        <Field label="Strategy (optional)"><input value={n.strategy} onChange={(e) => setN({ ...n, strategy: e.target.value })} /></Field>
        <button type="submit" disabled={a.busy || !n.name.trim()}>Create neighborhood</button>
      </form>}
      {a.node}
    </section>
  );
}
