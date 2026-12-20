import { useEffect, useMemo, useState, type FormEvent } from 'react';
import './lie.css';
import { ApiError, Badge, Empty, Field, Table, View, day, get, label, navigate, post, useAction, useAsk, useResource, when } from './lib';
import { IntelCard } from './outreach/intel';

// Lead Intelligence Engine (Outreach → Find Leads, Call Queue, Follow-ups,
// Scoreboard). Calls are manual click-to-call; nothing here dials, texts or
// emails. Every list shows counts with what they are counted against.

/* eslint-disable @typescript-eslint/no-explicit-any */
export const LIE_TABS: Array<[string, string]> = [['find', 'Find Leads'], ['calls', 'Call Queue'], ['follow-ups', 'Follow-ups'], ['scoreboard', 'Scoreboard']];
export const isLieTab = (t: string) => LIE_TABS.some(([k]) => k === t);

export function LieTab({ tab, role }: { tab: string; role: string }) {
  if (tab === 'find') return <FindLeads />;
  if (tab === 'calls') return <><CallQueue /><PresalesBoard /></>;
  if (tab === 'follow-ups') return <FollowUps role={role} />;
  return <Scoreboard role={role} />;
}

const key = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const RUN_KEY = 'lie.activeRun';
export const SESSION_KEY = 'lie.activeSession';
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string | null) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* private mode */ } },
};
export { store as lieStore };
export const MODE_LABEL: Record<string, string> = { free_scrape: 'Free Scrape', high_demand: 'High Demand', quick_wins: 'Quick Wins', growth_signals: 'Growth Signals' };
export const MODE_HELP: Record<string, string> = {
  free_scrape: 'Independent local businesses in the territory, checked for at least three customer-path problems.',
  high_demand: 'Trades facing a dated surge (weather warning or documented impact). Needs the signal and its source.',
  growth_signals: 'Businesses with a dated opening, expansion or new service. Needs the signal and its source.',
  quick_wins: 'Sole-proprietor visual and trade businesses with a confirmed missing or broken website, or no way to book online.',
};

// ── Find Leads ──────────────────────────────────────────────────────────
function FindLeads() {
  const [cat, reload] = useResource<any>('/api/lie/catalog');
  const [active, setActive] = useState<string | null>(() => store.get(RUN_KEY));
  const choose = (id: string | null) => { store.set(RUN_KEY, id); setActive(id); };
  return (
    <View r={cat} retry={reload} loading="Loading the lead catalog">
      {(c) => (
        <div className="lie stack">
          <SourceNote c={c} />
          {active ? <RunMonitor id={active} onClose={() => choose(null)} /> : null}
          <NewSearch c={c} onRun={choose} />
          <RecentRuns active={active} onPick={choose} />
          <ManualProspect />
        </div>
      )}
    </View>
  );
}

export function SourceNote({ c }: { c: any }) {
  const research = c.providers.find((p: any) => p.key === 'web_research')?.state ?? 'off';
  return (
    <section className="card" aria-labelledby="lie-src">
      <h2 id="lie-src">Sources</h2>
      <ul className="kv small">
        {c.extracts.length ? c.extracts.map((e: any) => (
          <li key={e.file}><span><strong>{e.file}</strong> — {e.records.toLocaleString()} places, {e.source} release {e.release}</span><span className="muted">{e.attribution.join('; ') || 'Attribution in the extract'}</span></li>
        )) : <li>No place extract is loaded. Run the extract script (see the LIE operating folder) and place the file in the extract folder.</li>}
        <li><span>Website research</span><Badge v={research === 'off' ? 'off' : research} /></li>
        {research === 'off' ? <li className="muted">Page checks are off, so new candidates wait for verification and are not qualified from the listing alone. An empty website field is not proof of no website.</li> : null}
        <li><span>Places list</span><span className="muted">Seed list (package v{c.package_version}); Census import is an owner task.</span></li>
      </ul>
    </section>
  );
}

export interface SearchPreset { mode?: string; state?: string; counties?: string[]; signal?: { date: string; description: string; url: string; kind: string } | null; industries?: string[];
  /** MB-4.10: cities and a radius chosen on the Find leads map. */
  cities?: string[]; radius?: { lat: number; lng: number; miles: number; label: string | null } | null }
export function NewSearch({ c, onRun, preset }: { c: any; onRun: (id: string) => void; preset?: SearchPreset }) {
  const states = Object.keys(c.places);
  const [f, setF] = useState(() => ({
    name: '', mode: preset?.mode ?? 'free_scrape', territoryMode: 'user_selected', state: preset?.state && states.includes(preset.state) ? preset.state : states[0] ?? 'UT', counties: (preset?.counties ?? []) as string[], cities: [] as string[], cityInput: '',
    industries: (preset?.industries ?? []) as string[], problemFilters: [] as string[], file: c.extracts[0]?.file ?? '', target: 300,
    pages: c.limits_default.pages, pagesPerBusiness: c.limits_default.pages_per_business, perPage: c.limits_default.per_page,
    sigDate: preset?.signal?.date ?? '', sigDesc: preset?.signal?.description ?? '', sigUrl: preset?.signal?.url ?? '', sigKind: preset?.signal?.kind ?? (preset?.mode === 'growth_signals' ? 'opening' : 'weather_warning'),
  }));
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  // The Find leads map and method list steer the form without wiping what was typed.
  const presetKey = JSON.stringify(preset ?? null);
  useEffect(() => {
    if (!preset) return;
    setF((cur) => ({
      ...cur, mode: preset.mode ?? cur.mode, state: preset.state && states.includes(preset.state) ? preset.state : cur.state, counties: preset.counties ?? cur.counties,
      cities: preset.cities?.length ? [...new Set([...cur.cities, ...preset.cities])] : cur.cities,
      industries: preset.industries?.length ? preset.industries : cur.industries,
      ...(preset.signal ? { sigDate: preset.signal.date, sigDesc: preset.signal.description, sigUrl: preset.signal.url, sigKind: preset.signal.kind } : {}),
    }));
  }, [presetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const counties: Record<string, string[]> = useMemo(() => c.places[f.state]?.counties ?? {}, [c, f.state]);
  const extract = c.extracts.find((e: any) => e.file === f.file);
  const cityOptions = useMemo(() => {
    const seed = (f.counties.length ? f.counties : Object.keys(counties)).flatMap((k) => counties[k] ?? []);
    const fromExtract = (extract?.cities ?? []).map((x: any) => x.name);
    return [...new Set([...seed, ...fromExtract])].sort();
  }, [f.counties, counties, extract]);
  const [terr, setTerr] = useState<any>(null);
  useEffect(() => {
    if (f.territoryMode !== 'agent_recommended') return;
    let live = true;
    get(`/api/lie/territory?state=${f.state}${f.industries.length ? `&industries=${f.industries.join(',')}` : ''}`).then((r) => { if (live) setTerr(r); }, () => { if (live) setTerr(null); });
    return () => { live = false; };
  }, [f.territoryMode, f.state, f.industries]);
  const a = useAction();
  const addCity = () => {
    const v = f.cityInput.trim();
    if (v && !f.cities.includes(v)) set({ cities: [...f.cities, v], cityInput: '' });
    else set({ cityInput: '' });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      const signal = f.mode === 'free_scrape' ? null : { date: f.sigDate, description: f.sigDesc, source_url: f.sigUrl, kind: f.mode === 'high_demand' ? f.sigKind : f.sigKind === 'weather_warning' || f.sigKind === 'documented_impact' ? 'opening' : f.sigKind };
      const camp = await post('/api/lie/searches', {
        name: f.name || `${MODE_LABEL[f.mode]} — ${preset?.radius ? `${preset.radius.miles} mi around ${preset.radius.label ?? `${preset.radius.lat}, ${preset.radius.lng}`}` : f.cities.join(', ') || f.counties.join(', ') || f.state}`, mode: f.mode, territoryMode: f.territoryMode, state: f.state,
        counties: f.counties, cities: f.cities, industries: f.industries, problemFilters: f.problemFilters, signal,
        radius: preset?.radius && preset.state === f.state ? { lat: preset.radius.lat, lng: preset.radius.lng, miles: preset.radius.miles, label: preset.radius.label } : null,
      });
      const run = await post(`/api/lie/searches/${camp.id}/runs`, { file: f.file, target: f.target, idempotencyKey: key(), limits: { pages: f.pages, pages_per_business: f.pagesPerBusiness, per_page: f.perPage } });
      onRun(run.id);
      return run;
    }, 'Search started. Progress is below; it keeps running if you leave this page.');
  };
  return (
    <section className="card" aria-labelledby="lie-new">
      <h2 id="lie-new">New search</h2>
      <form className="stack" onSubmit={submit}>
        <fieldset className="option">
          <legend>Mode</legend>
          <div className="lie-seg" role="radiogroup" aria-label="Mode">
            {c.modes.map((m: string) => (
              <label key={m} className="check"><input type="radio" name="lie-mode" checked={f.mode === m} onChange={() => set({ mode: m, sigKind: m === 'high_demand' ? 'weather_warning' : 'opening' })} /> {MODE_LABEL[m] ?? label(m)}</label>
            ))}
          </div>
          <p className="muted small">{MODE_HELP[f.mode]}</p>
          {f.mode !== 'free_scrape' ? (
            <div className="lie-grid3">
              <Field label="Signal date"><input type="date" required value={f.sigDate} onChange={(e) => set({ sigDate: e.target.value })} /></Field>
              <Field label="Signal type">
                <select value={f.sigKind} onChange={(e) => set({ sigKind: e.target.value })}>
                  {(f.mode === 'high_demand' ? ['weather_warning', 'documented_impact'] : ['opening', 'expansion', 'new_service']).map((k) => <option key={k} value={k}>{label(k)}</option>)}
                </select>
              </Field>
              <Field label="Source URL" hint="The page that documents the signal."><input type="url" required value={f.sigUrl} onChange={(e) => set({ sigUrl: e.target.value })} /></Field>
              <Field label="What happened"><input required value={f.sigDesc} onChange={(e) => set({ sigDesc: e.target.value })} /></Field>
            </div>
          ) : null}
        </fieldset>

        <fieldset className="option">
          <legend>Territory</legend>
          {preset?.radius && preset.state === f.state ? <p className="small" data-testid="radius-note"><strong>Radius:</strong> {preset.radius.miles} miles around {preset.radius.label ?? `${preset.radius.lat}, ${preset.radius.lng}`} (set on the map above). Only businesses inside the circle are searched.</p> : null}
          <div className="row">
            <label className="check"><input type="radio" name="lie-terr" checked={f.territoryMode === 'user_selected'} onChange={() => set({ territoryMode: 'user_selected' })} /> I choose</label>
            <label className="check"><input type="radio" name="lie-terr" checked={f.territoryMode === 'agent_recommended'} onChange={() => set({ territoryMode: 'agent_recommended' })} /> Recommend one from our results</label>
          </div>
          <div className="lie-grid3">
            <Field label="State">
              <select value={f.state} onChange={(e) => set({ state: e.target.value, counties: [], cities: [] })}>
                {states.map((s) => <option key={s}>{s}</option>)}
              </select>
            </Field>
            <Field label="Add a city" hint={`${cityOptions.length} cities in the list; type to search.`}>
              <div className="row nowrap">
                <input list="lie-cities" value={f.cityInput} onChange={(e) => set({ cityInput: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCity(); } }} />
                <button type="button" className="secondary" onClick={addCity}>Add</button>
              </div>
              <datalist id="lie-cities">{cityOptions.map((x) => <option key={x} value={x} />)}</datalist>
            </Field>
          </div>
          {f.cities.length ? (
            <ul className="lie-chips" aria-label="Chosen cities">
              {f.cities.map((x) => <li key={x}>{x} <button type="button" className="link" aria-label={`Remove ${x}`} onClick={() => set({ cities: f.cities.filter((y) => y !== x) })}>×</button></li>)}
            </ul>
          ) : <p className="muted small">No cities chosen: the whole of the chosen counties (or state) is searched.</p>}
          <details>
            <summary>Counties ({f.counties.length || 'all'})</summary>
            <div className="lie-checks">
              {Object.keys(counties).map((k) => <label key={k} className="check"><input type="checkbox" checked={f.counties.includes(k)} onChange={() => set({ counties: toggle(f.counties, k) })} /> {k}</label>)}
            </div>
          </details>
          {terr && f.territoryMode === 'agent_recommended' ? (
            <div className="note" role="status">
              <p><strong>Recommended: {terr.recommended ?? 'none yet'}</strong>. {terr.why}</p>
              {terr.cold_start ? <p className="small">{terr.cold_start_note}</p> : null}
              <details><summary>All samples ({terr.ranked.length})</summary>
                <Table empty="No samples." rows={terr.ranked.slice(0, 15)} cols={[['Territory', (r) => r.territory], ['Checked', (r) => r.checked], ['Qualified', (r) => r.qualified], ['Meetings', (r) => r.meetings], ['Score', (r) => r.score]]} />
              </details>
            </div>
          ) : null}
        </fieldset>

        <fieldset className="option">
          <legend>Industries ({f.industries.length} chosen)</legend>
          <div className="row"><button type="button" className="secondary sm" onClick={() => set({ industries: c.industries.map((i: any) => i.key) })}>All industries</button>{f.industries.length ? <button type="button" className="secondary sm" onClick={() => set({ industries: [] })}>Clear</button> : null}</div>
          <div className="lie-industries">
            {c.industries.map((i: any) => (
              <label key={i.key} className={`lie-ind${f.industries.includes(i.key) ? ' on' : ''}`}>
                <span className="row nowrap"><input type="checkbox" checked={f.industries.includes(i.key)} onChange={() => set({ industries: toggle(f.industries, i.key) })} /> <strong>{i.label}</strong></span>
                <span className="small muted">Likely offer: {i.expected_offer}</span>
                <span className="small">Checks: {i.common_problems.join(' · ')}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <details className="option-box">
          <summary>Problem filters ({f.problemFilters.length || 'any'})</summary>
          <p className="muted small">Only keep businesses where one of these is observed. Leave empty to check everything.</p>
          <div className="lie-checks">
            {c.recipes.map((r: any) => <label key={r.key} className="check"><input type="checkbox" checked={f.problemFilters.includes(r.key)} onChange={() => set({ problemFilters: toggle(f.problemFilters, r.key) })} /> {r.customer_task}</label>)}
          </div>
        </details>

        <div className="lie-grid3">
          <Field label="Place extract">
            <select required value={f.file} onChange={(e) => set({ file: e.target.value })}>
              {c.extracts.map((e: any) => <option key={e.file} value={e.file}>{e.file} ({e.records.toLocaleString()})</option>)}
            </select>
          </Field>
          <Field label="Qualified leads wanted" hint="300 by default. Use 5–20 for a pilot."><input type="number" min={1} max={30000} value={f.target} onChange={(e) => set({ target: Number(e.target.value) })} /></Field>
          <Field label="Name (optional)"><input value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        </div>
        <details>
          <summary>Run limits</summary>
          <div className="lie-grid3">
            <Field label="Pages fetched (ceiling)"><input type="number" min={0} value={f.pages} onChange={(e) => set({ pages: Number(e.target.value) })} /></Field>
            <Field label="Pages per business"><input type="number" min={1} max={10} value={f.pagesPerBusiness} onChange={(e) => set({ pagesPerBusiness: Number(e.target.value) })} /></Field>
            <Field label="Candidates per step"><input type="number" min={1} max={500} value={f.perPage} onChange={(e) => set({ perPage: Number(e.target.value) })} /></Field>
          </div>
          <p className="muted small">Browser time, model tokens and cash are capped at {c.limits_default.browser_seconds}, {c.limits_default.tokens} and ${c.limits_default.cash_cents / 100}: no paid provider runs.</p>
        </details>
        <button type="submit" disabled={a.busy || !f.industries.length || !f.file}>{a.busy ? 'Starting…' : f.industries.length ? 'Find leads' : 'Choose at least one industry'}</button>
        {a.node}
      </form>
    </section>
  );
}

const STAGES = ['raw', 'duplicate', 'held', 'suppressed', 'checked', 'qualified', 'rejected', 'retry'];
export function RunMonitor({ id, onClose }: { id: string; onClose: () => void }) {
  const [r, reload] = useResource<any>(`/api/lie/runs/${id}`);
  const live = r.state === 'ready' && ['queued', 'running'].includes(r.data.status);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(reload, 3000);
    return () => clearInterval(t);
  }, [live, reload]);
  const a = useAction();
  const act = (x: string) => void a.run(async () => { await post(`/api/lie/runs/${id}/${x}`, {}); reload(); });
  if (r.state === 'error' && r.failure.kind === 'not_found') return <p className="note warn">That search no longer exists. <button type="button" className="link" onClick={onClose}>Dismiss</button></p>;
  return (
    <section className="card" aria-labelledby="lie-run" aria-live="polite">
      <div className="row between"><h2 id="lie-run">Search progress</h2><button type="button" className="secondary" onClick={onClose}>Hide</button></div>
      <View r={r} retry={reload}>
        {(d) => {
          const pct = d.progress.total ? Math.round((d.progress.offset / d.progress.total) * 100) : 0;
          return (
            <div className="stack">
              <p><Badge v={d.status} /> {d.progress.offset.toLocaleString()} of {d.progress.total.toLocaleString()} places screened ({pct}%) · target {d.target} qualified · release {d.source_release}</p>
              <progress max={d.progress.total || 1} value={d.progress.offset} aria-label="Places screened" />
              {d.research === 'off' ? <p className="note warn">Page checks are off. {d.awaiting_verification} candidates await verification; none are qualified from the listing alone.</p> : <p className="small muted">Research mode: {d.research}. {d.awaiting_verification} awaiting a decision.</p>}
              {d.shortfall_reason ? <p className="note warn">{d.shortfall_reason}</p> : null}
              {d.last_error ? <p className="note warn">{d.last_error}</p> : null}
              <ul className="lie-stats" aria-label="Candidates by stage">
                {STAGES.map((s) => <li key={s}><strong>{d.stage_counts?.[s] ?? 0}</strong> {label(s)}</li>)}
              </ul>
              <p className="small">Used: {d.usage.pages} of {d.limits.pages} pages · {d.usage.browser_seconds}s browser · {d.usage.tokens} tokens · ${(d.usage.cash_cents / 100).toFixed(2)} · {Array.isArray(d.failures) ? d.failures.length : 0} fetch failures (recorded as unknown, never a finding)</p>
              <div className="row">
                {['queued', 'running'].includes(d.status) ? <button type="button" className="secondary" disabled={a.busy} onClick={() => act('pause')}>Pause</button> : null}
                {d.status === 'paused' ? <button type="button" disabled={a.busy} onClick={() => act('resume')}>Resume</button> : null}
                {['queued', 'running', 'paused'].includes(d.status) ? <button type="button" className="danger" disabled={a.busy} onClick={() => act('cancel')}>Cancel</button> : null}
              </div>
              {a.node}
              <h3>Qualified leads ({d.qualified.length}{d.qualified.length === 100 ? '+' : ''})</h3>
              <Table empty="None yet." rows={d.qualified} cols={[
                ['Business', (x) => <IntelCard opp={x.id} name={x.name} />], ['Town', (x) => x.hq_city ?? '—'], ['Industry', (x) => label(x.industry ?? '—')], ['Why call', (x) => <span className="small">{x.why_call}</span>], ['Status', (x) => <Badge v={x.status} />],
              ]} />
              <p className="small muted">Attribution: {(Array.isArray(d.source_attribution) ? d.source_attribution : []).map((x: any) => typeof x === 'string' ? x : `${x.dataset ?? 'source'}${x.license ? ` (${x.license})` : ''}`).filter((x: string, i: number, all: string[]) => all.indexOf(x) === i).join('; ') || d.source_kind}</p>
            </div>
          );
        }}
      </View>
    </section>
  );
}

export function RecentRuns({ active, onPick }: { active: string | null; onPick: (id: string) => void }) {
  const [r, reload] = useResource<any[]>('/api/lie/runs');
  return (
    <section className="card" aria-labelledby="lie-runs">
      <div className="row between"><h2 id="lie-runs">Recent searches</h2><button type="button" className="secondary" onClick={reload}>Refresh</button></div>
      <View r={r} retry={reload}>
        {(rows) => <Table empty="No searches yet." rows={rows} cols={[
          ['Search', (x) => x.campaign], ['Started', (x) => when(x.created_at)], ['Status', (x) => <Badge v={x.status} />],
          ['Screened', (x) => `${x.cursor?.offset ?? 0} of ${x.cursor?.total ?? 0}`], ['Qualified', (x) => `${x.stage_counts?.qualified ?? 0} of ${x.target}`],
          ['View', (x) => x.id === active ? <span className="muted small">Shown above</span> : <button type="button" className="link" onClick={() => onPick(x.id)}>Open</button>],
        ]} />}
      </View>
    </section>
  );
}

export function ManualProspect() {
  const [f, setF] = useState({ name: '', phone: '', website: '', city: '', state: 'UT', industry: '' });
  const a = useAction();
  return (
    <details className="card">
      <summary><strong>Add a prospect by hand</strong></summary>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void a.run(() => post('/api/lie/prospects', { ...f, website: f.website || null, city: f.city || null, industry: f.industry || null }), 'Added to the call queue as a manual prospect (research not attached yet).'); }}>
        <div className="lie-grid3">
          <Field label="Business name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Business phone"><input required type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Website (optional)"><input value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} /></Field>
          <Field label="City"><input value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></Field>
          <Field label="State"><input required maxLength={2} value={f.state} onChange={(e) => setF({ ...f, state: e.target.value.toUpperCase() })} /></Field>
        </div>
        <button type="submit" disabled={a.busy}>Add prospect</button>
        {a.node}
      </form>
    </details>
  );
}

// ── Call Queue ──────────────────────────────────────────────────────────
export function CallQueue() {
  const [r, reload] = useResource<any[]>('/api/lie/queue');
  const [picked, setPicked] = useState<string[]>([]);
  const [session] = useState<string | null>(() => store.get(SESSION_KEY));
  const a = useAction();
  const start = () => void a.run(async () => {
    const s = await post('/api/lie/sessions', { opportunityIds: picked.slice(0, 30), idempotencyKey: key() });
    store.set(SESSION_KEY, s.id);
    navigate(`/app/outreach/call/${s.id}`);
  });
  const toggle = (id: string) => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : picked.length >= 30 ? picked : [...picked, id]);
  return (
    <div className="lie stack">
      <section className="card" aria-labelledby="lie-q">
        <div className="row between">
          <h2 id="lie-q">All callable leads</h2>
          <div className="row">
            {session ? <a className="button secondary" href={`/app/outreach/call/${session}`}>Resume session</a> : null}
            <button type="button" disabled={a.busy || !picked.length} onClick={start}>{picked.length ? `Start dialing ${picked.length} selected` : 'Select leads to dial'}</button>
          </div>
        </div>
        <p className="muted small">Order is fixed when the session starts. Calls are placed by you from your phone; this screen records what happened.</p>
        {a.node}
        <View r={r} retry={reload}>
          {(rows) => rows.length ? <Table empty="" rows={rows} cols={[
            ['Select', (x) => <input type="checkbox" aria-label={`Select ${x.name}`} checked={picked.includes(x.id)} onChange={() => toggle(x.id)} />],
            ['Business', (x) => <IntelCard opp={x.id} name={x.name} />], ['Town', (x) => `${x.hq_city ?? '—'}${x.hq_county ? `, ${x.hq_county}` : ''}`], ['Industry', (x) => label(x.industry ?? '—')],
            ['Findings', (x) => x.findings], ['Status', (x) => <Badge v={x.status} />], ['Why call', (x) => <span className="small">{x.why_call}</span>],
          ]} /> : <Empty title="No one to call right now." why="Run Find Leads, or check Follow-ups for callbacks that are due." />}
        </View>
      </section>
    </div>
  );
}

export function Pitches() {
  const [r, reload] = useResource<any[]>('/api/lie/pitches');
  const [cat] = useResource<any>('/api/lie/catalog');
  const [edit, setEdit] = useState<string | null>(null);
  return (
    <section className="card" aria-labelledby="lie-p">
      <h2 id="lie-p">Pitches</h2>
      <p className="muted small">Each save makes a new version; calls record the version actually used.</p>
      <View r={r} retry={reload}>
        {(rows) => (
          <ul className="timeline">
            {rows.map((p) => (
              <li key={p.id}>
                <div className="row between">
                  <span><strong>{p.name}</strong> <Badge v={p.kind} /> <span className="muted small">v{p.current_version}</span></span>
                  <button type="button" className="link" onClick={() => setEdit(edit === p.id ? null : p.id)}>{edit === p.id ? 'Close' : 'Edit'}</button>
                </div>
                <p className="small">{p.body.opener_line}</p>
                {edit === p.id ? <PitchEditor p={p} offers={cat.state === 'ready' ? cat.data.offers : []} onSaved={() => { setEdit(null); reload(); }} /> : null}
              </li>
            ))}
          </ul>
        )}
      </View>
    </section>
  );
}

export function PitchEditor({ p, offers, onSaved }: { p: any; offers: any[]; onSaved: (versionId?: string) => void }) {
  const [b, setB] = useState(() => ({
    opener_line: p.body.opener_line, follow: p.body.follow ?? '', roadmap: [...p.body.roadmap] as string[], offer_key: p.body.offer_key ?? null,
    // Written scripts (e.g. the Mil pitch) keep their "when … say …" lines and notes through an edit.
    ...(p.body.script ? { script: p.body.script.map((s: { when: string; say: string }) => ({ ...s })) as Array<{ when: string; say: string }> } : {}),
    ...(p.body.notes ? { notes: [...p.body.notes] as string[] } : {}),
  }));
  const a = useAction();
  const { ask, node } = useAsk();
  const save = () => void a.run(async () => { const r = await post(`/api/lie/pitches/${p.id}/versions`, { body: b, expectedVersion: p.current_version }); onSaved(r.versionId); return r; }, (r: any) => `Saved as version ${r.version}.`);
  const variant = () => void a.run(async () => {
    const v = await ask({ title: 'Save as my variant', fields: [{ name: 'name', label: 'Variant name', required: true, initial: `${p.name} (mine)` }] });
    if (!v) return null;
    const made = await post('/api/lie/pitches', { name: v.name, fromTemplateId: p.id });
    await post(`/api/lie/pitches/${made.id}/versions`, { body: b, expectedVersion: 1 });
    onSaved();
    return made;
  }, (r: any) => (r ? 'Variant saved.' : null));
  return (
    <div className="stack">
      <Field label="Opener"><textarea rows={2} value={b.opener_line} onChange={(e) => setB({ ...b, opener_line: e.target.value })} /></Field>
      <Field label="Follow"><textarea rows={2} value={b.follow} onChange={(e) => setB({ ...b, follow: e.target.value })} /></Field>
      <fieldset className="option"><legend>Roadmap (six steps)</legend>
        <ol className="stack">{b.roadmap.map((s, i) => <li key={i}><input aria-label={`Step ${i + 1}`} value={s} onChange={(e) => { const r = [...b.roadmap]; r[i] = e.target.value; setB({ ...b, roadmap: r }); }} /></li>)}</ol>
      </fieldset>
      {b.script ? (
        <fieldset className="option"><legend>Script</legend>
          <ol className="stack">{b.script.map((s, i) => (
            <li key={i} className="stack">
              <input aria-label={`Script line ${i + 1}: when`} value={s.when} onChange={(e) => { const r = b.script!.map((x) => ({ ...x })); r[i].when = e.target.value; setB({ ...b, script: r }); }} />
              <textarea aria-label={`Script line ${i + 1}: say`} rows={2} value={s.say} onChange={(e) => { const r = b.script!.map((x) => ({ ...x })); r[i].say = e.target.value; setB({ ...b, script: r }); }} />
            </li>
          ))}</ol>
        </fieldset>
      ) : null}
      {b.notes ? b.notes.map((n, i) => <Field key={i} label={`Note ${i + 1}`}><input value={n} onChange={(e) => { const r = [...b.notes!]; r[i] = e.target.value; setB({ ...b, notes: r }); }} /></Field>) : null}
      <Field label="Default offer">
        <select value={b.offer_key ?? ''} onChange={(e) => setB({ ...b, offer_key: e.target.value || null })}>
          <option value="">Recommended for the lead</option>
          {offers.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </select>
      </Field>
      <div className="row"><button type="button" disabled={a.busy} onClick={save}>Save new version</button><button type="button" className="secondary" disabled={a.busy} onClick={variant}>Save as my variant</button></div>
      {a.node}{node}
    </div>
  );
}

// ── Follow-ups ──────────────────────────────────────────────────────────
const TZS = ['America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Chicago', 'America/New_York', 'America/Boise', 'Pacific/Honolulu', 'America/Anchorage'];
export { TZS as LIE_TZS };
export function FollowUps({ role }: { role: string }) {
  const [bucket, setBucket] = useState('all');
  const [caller, setCaller] = useState('');
  const [r, reload] = useResource<any[]>(`/api/lie/follow-ups?bucket=${bucket}${caller ? `&caller=${caller}` : ''}`);
  const [all] = useResource<any[]>(role === 'staff' ? null : '/api/lie/follow-ups?bucket=all');
  const { ask, node } = useAsk();
  const a = useAction();
  const callers = all.state === 'ready' ? [...new Map(all.data.map((x) => [x.assigned_to, x.assignee_email ?? x.assigned_to])).entries()] : [];
  const reschedule = (u: any) => void a.run(async () => {
    const v = await ask({ title: `Reschedule ${u.name}`, fields: [
      { name: 'local', label: `New time (prospect local, ${u.timezone})`, type: 'datetime-local', required: true },
      { name: 'reason', label: 'Reason', required: true },
    ] });
    if (!v) return null;
    return post(`/api/lie/follow-ups/${u.id}/reschedule`, { localDateTime: String(v.local).slice(0, 16), timezone: u.timezone, reason: v.reason }).then((x) => { reload(); return x; });
  }, (x: any) => (x ? 'Rescheduled; the earlier time stays in the history.' : null));
  return (
    <div className="lie stack">
      <div className="row filters">
        <div className="tabs" role="group" aria-label="When">
          {['overdue', 'today', 'upcoming', 'all'].map((b) => <button key={b} type="button" className={bucket === b ? '' : 'secondary'} aria-pressed={bucket === b} onClick={() => setBucket(b)}>{label(b)}</button>)}
        </div>
        {role !== 'staff' ? (
          <Field label="Caller">
            <select value={caller} onChange={(e) => setCaller(e.target.value)}>
              <option value="">Everyone</option>
              {callers.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
            </select>
          </Field>
        ) : null}
      </div>
      {a.node}
      <View r={r} retry={reload}>
        {(rows) => <Table empty="Nothing in this bucket." rows={rows} cols={[
          ['Business', (u) => <><IntelCard opp={u.opportunity_id} name={u.name} /><br /><span className="small muted">{u.hq_city ?? ''} · {label(u.opportunity_status)}</span></>],
          ['Due', (u) => <><Badge v={u.bucket} /> {u.due_local}<br /><span className="small muted">You: {u.due_caller_local}</span></>],
          ['Ask for', (u) => u.ask_for ?? '—'], ['Reason', (u) => u.reason],
          ['Last call', (u) => u.last_attempt ? <span className="small">{label(u.last_attempt.outcome)}{u.last_attempt.offer_key ? ` · ${label(u.last_attempt.offer_key)}` : ''}{u.last_attempt.price_quoted_usd ? ` · $${u.last_attempt.price_quoted_usd}` : ''}{u.last_attempt.notes ? ` — ${u.last_attempt.notes}` : ''}</span> : '—'],
          ['Actions', (u) => (
            <div className="stack">
              <a className="button" href={`/app/outreach/call/lead/${u.opportunity_id}`}>Reopen showcase</a>
              <button type="button" className="secondary" onClick={() => reschedule(u)}>Reschedule</button>
              {Array.isArray(u.history) && u.history.length > 1 ? (
                <details><summary className="small">History ({u.history.length})</summary>
                  <ul className="small">{u.history.map((h: any, i: number) => <li key={i}>{when(h.at)} — {label(h.action)}{h.reason ? `: ${h.reason}` : ''}</li>)}</ul>
                </details>
              ) : null}
            </div>
          )],
        ]} />}
      </View>
      {node}
    </div>
  );
}

// ── Scoreboard ──────────────────────────────────────────────────────────
export function Scoreboard({ role }: { role: string }) {
  const today = new Date();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const [f, setF] = useState({ from: iso(new Date(today.getTime() - 30 * 86_400_000)), to: iso(new Date(today.getTime() + 86_400_000)), territory: '', industry: '', mode: '', issue: '', offer: '', pitchVersionId: '', caller: '' });
  const qs = new URLSearchParams(Object.entries({ ...f, from: `${f.from}T00:00:00Z`, to: `${f.to}T00:00:00Z` }).filter(([, v]) => v)).toString();
  const [r, reload] = useResource<any>(`/api/lie/scoreboard?${qs}`);
  const [cat] = useResource<any>('/api/lie/catalog');
  const [pitches] = useResource<any[]>('/api/lie/pitches');
  const c = cat.state === 'ready' ? cat.data : null;
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  return (
    <div className="lie stack">
      <form className="lie-grid4 filters" onSubmit={(e) => e.preventDefault()} aria-label="Scoreboard filters">
        <Field label="From"><input type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} /></Field>
        <Field label="To (exclusive)"><input type="date" value={f.to} onChange={(e) => set({ to: e.target.value })} /></Field>
        <Field label="Town"><input value={f.territory} onChange={(e) => set({ territory: e.target.value })} /></Field>
        <Field label="Industry"><select value={f.industry} onChange={(e) => set({ industry: e.target.value })}><option value="">All</option>{c?.industries.map((i: any) => <option key={i.key} value={i.key}>{i.label}</option>)}</select></Field>
        <Field label="Mode"><select value={f.mode} onChange={(e) => set({ mode: e.target.value })}><option value="">All</option>{Object.entries(MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Issue"><select value={f.issue} onChange={(e) => set({ issue: e.target.value })}><option value="">All</option>{c?.recipes.map((x: any) => <option key={x.key} value={x.key}>{x.customer_task}</option>)}</select></Field>
        <Field label="Offer"><select value={f.offer} onChange={(e) => set({ offer: e.target.value })}><option value="">All</option>{c?.offers.map((o: any) => <option key={o.key} value={o.key}>{o.label}</option>)}</select></Field>
        <Field label="Pitch version"><select value={f.pitchVersionId} onChange={(e) => set({ pitchVersionId: e.target.value })}><option value="">All</option>{pitches.state === 'ready' ? pitches.data.map((p) => <option key={p.version_id} value={p.version_id}>{p.name} v{p.current_version}</option>) : null}</select></Field>
        {role !== 'staff' ? <Field label="Caller id (optional)"><input value={f.caller} onChange={(e) => set({ caller: e.target.value.trim() })} /></Field> : null}
      </form>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <p className="note warn small">{d.caution}</p>
            <ul className="lie-stats" aria-label="Counts">
              {Object.entries(d.counts).map(([k, v]) => <li key={k}><strong>{k.endsWith('_minor') ? `$${(Number(v) / 100).toLocaleString()}` : String(v)}</strong> {label(k.replace(/_minor$/, ''))}</li>)}
            </ul>
            <section className="card" aria-labelledby="lie-rates"><h2 id="lie-rates">Rates</h2>
              <ul className="kv">
                {Object.entries(d.rates).map(([k, v]: [string, any]) => <li key={k}><span>{label(k)}</span><strong>{v.count} of {v.denominator} {v.denominator_name}{v.rate != null ? ` (${v.rate}%)` : ''}</strong></li>)}
              </ul>
              <p className="small muted">Fees agreed and cash received are tracked separately; contracted is the accepted proposal total.</p>
            </section>
            <div className="grid">
              <section className="card" aria-labelledby="lie-rej"><h2 id="lie-rej">Why they declined</h2>
                <Table empty="No declines in this range." rows={d.rejection_reasons} cols={[['Stage', (x) => label(x.declined_stage ?? '—')], ['Reason', (x) => label(x.declined_reason ?? '—')], ['Calls', (x) => x.n]]} />
              </section>
              <section className="card" aria-labelledby="lie-fc"><h2 id="lie-fc">Findings checked with owners</h2>
                <Table empty="No findings reviewed in this range." rows={d.finding_confirmation} cols={[['Issue', (x) => label(x.recipe)], ['Confirmed', (x) => `${x.confirmed} of ${x.total}`], ['Corrected', (x) => x.corrected], ['Dismissed', (x) => x.dismissed]]} />
              </section>
            </div>
            <section className="card" aria-labelledby="lie-co"><h2 id="lie-co">Cohorts (week × town × industry)</h2>
              <Table empty="No calls in this range." rows={d.cohorts} cols={[['Week', (x) => x.week], ['Town', (x) => x.territory], ['Industry', (x) => label(x.industry ?? '—')], ['Attempts', (x) => x.attempts], ['Owner conversations', (x) => `${x.owner_conversations} of ${x.attempts}`], ['Interested', (x) => `${x.interested} of ${x.owner_conversations}`]]} />
            </section>
          </>
        )}
      </View>
    </div>
  );
}

export function errText(e: unknown) { return e instanceof ApiError ? e.failure.message : 'Something went wrong.'; }
export { day as lieDay };

/** Booked prospects and where each stands before the meeting and handoff. */
export function PresalesBoard() {
  const [r, reload] = useResource<any[]>('/api/lie/presales');
  return (
    <section className="card wide" aria-labelledby="lie-pre-h">
      <h2 id="lie-pre-h">Booked meetings</h2>
      <p className="muted small">Prospects saved and booked from a call. Open a lead from Follow-ups or the call screen for the questionnaire, mock-up, plan and handoff.</p>
      <View r={r} retry={reload}>
        {(rows) => (
          <Table rows={rows} empty="No booked meetings yet." cols={[
            ['Business', (p: any) => p.name],
            ['Meeting', (p: any) => (p.meeting_at ? when(p.meeting_at) : 'Not scheduled')],
            ['Stage', (p: any) => <Badge v={p.opportunity_status} />],
            ['Engagement', (p: any) => (p.engagement_id ? 'Linked' : '—')],
          ]} />
        )}
      </View>
    </section>
  );
}

/** "Came from LIE" note on a client record. Renders nothing for other clients. */
export function LieOrigin({ clientId }: { clientId: string }) {
  const [r] = useResource<any>(`/api/lie/origin?clientId=${clientId}`);
  if (r.state !== 'ready' || !r.data?.opportunity_id) return null;
  const o = r.data;
  return (
    <section className="card" aria-labelledby="lie-origin-h">
      <h2 id="lie-origin-h">Origin</h2>
      <p>Found by Lead Intelligence in <strong>{o.campaign}</strong>{o.first_call ? <> · first call {when(o.first_call)}</> : null} · <Badge v={o.status} /></p>
      <p className="muted small">Attribution: outbound call. The call history, findings and questionnaire stay on the lead.</p>
    </section>
  );
}
