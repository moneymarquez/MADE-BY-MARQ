import { useEffect, useMemo, useState } from 'react';
import { View, label, post, useAction, useResource, when } from '../lib';
import { MODE_HELP, MODE_LABEL, SourceNote } from '../lie';
import { Toggle } from './ui';
import type { RadiusValue } from './radius';

// Find Leads configuration panel (issue #76 §3): updates as soon as the
// method changes, with no scrolling. Three questions — Where? (recommended
// counties with reasons, thin evidence marked exploratory), Who? (up to 10
// ranked industries), How many? (10/20/50/100/300/custom, optionally split
// across industries) — plus the dated signal High Demand and Growth Signals
// need, and an Advanced section (extract, city or radius from the map).

/* eslint-disable @typescript-eslint/no-explicit-any */
const key = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const COUNTS = [10, 20, 50, 100, 300];

/** Even split of a total across n groups (remainder to the first ones). */
function splitCount(total: number, n: number): number[] {
  if (n <= 0) return [];
  const base = Math.floor(total / n), extra = total % n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
}

/** The newest extract whose region names this state (else the newest). */
function extractFor(extracts: any[], state: string, stateName: string): string {
  const hit = extracts.find((e) => new RegExp(`(^|[\\s,-])(${state}|${stateName})$`, 'i').test(String(e.region ?? '').trim()));
  return (hit ?? extracts[0])?.file ?? '';
}

export interface FindState { mode: string; state: string; counties: string[]; industries: string[]; cities: string[]; radius: RadiusValue | null }

export function FindConfig({ c, f, set, onStarted, preferFile }: { c: any; f: FindState; set: (p: Partial<FindState>) => void; onStarted: (runIds: string[]) => void; preferFile?: string | null }) {
  const [rec, reloadRec] = useResource<any>(`/api/lie/recommend?mode=${f.mode}&state=${f.state}`);
  const [count, setCount] = useState(20);
  const [custom, setCustom] = useState(false);
  const [split, setSplit] = useState(false);
  const [sig, setSig] = useState({ date: '', kind: 'weather_warning', url: '', description: '' });
  const stateName = c.places[f.state]?.name ?? f.state;
  const [file, setFile] = useState(() => preferFile || extractFor(c.extracts, f.state, stateName));
  useEffect(() => { setFile(preferFile || extractFor(c.extracts, f.state, stateName)); }, [f.state, preferFile, c.extracts, stateName]);
  useEffect(() => { setSig((s) => ({ ...s, kind: f.mode === 'high_demand' ? 'weather_warning' : 'opening' })); }, [f.mode]);
  const needsSignal = f.mode === 'high_demand' || f.mode === 'growth_signals';
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const shares = useMemo(() => splitCount(count, f.industries.length), [count, f.industries.length]);
  const a = useAction();
  const where = f.radius ? `${f.radius.miles} mi around ${f.radius.label ?? 'the map point'}` : f.cities.length ? f.cities.join(', ') : f.counties.length ? f.counties.map((x) => `${x} County`).join(', ') : stateName;
  const start = () => void a.run(async () => {
    const signal = needsSignal ? { date: sig.date, description: sig.description, source_url: sig.url, kind: sig.kind } : null;
    const radius = f.radius && !(f.radius.lat === 0 && f.radius.lng === 0) ? { lat: f.radius.lat, lng: f.radius.lng, miles: f.radius.miles, label: f.radius.label } : null;
    const plans = split && f.industries.length > 1 ? f.industries.map((ind, i) => ({ industries: [ind], target: shares[i] })).filter((p) => p.target > 0) : [{ industries: f.industries, target: count }];
    const ids: string[] = [];
    for (const p of plans) {
      const camp = await post('/api/lie/searches', {
        name: `${MODE_LABEL[f.mode]} — ${p.industries.length === 1 ? `${label(p.industries[0])} · ` : ''}${where}`, mode: f.mode, territoryMode: 'user_selected', state: f.state,
        counties: f.counties, cities: f.cities, industries: p.industries, problemFilters: [], signal, radius,
      });
      const run = await post(`/api/lie/searches/${camp.id}/runs`, { file, target: p.target, idempotencyKey: key() });
      ids.push(run.id);
    }
    onStarted(ids);
    return ids;
  }, (ids) => `${ids.length === 1 ? 'Search started' : `${ids.length} searches started`}. Results stream into Live search results below; new leads wait in Approvals on the Calls page.`);
  return (
    <section className="or-card or-config" aria-labelledby="fc-h" aria-live="polite">
      <h2 id="fc-h" className="or-h2">{MODE_LABEL[f.mode]}</h2>
      <p className="or-muted small">{MODE_HELP[f.mode]}</p>

      <fieldset className="or-q">
        <legend><span className="or-qn">1</span> Where?</legend>
        <label className="or-field"><span>State</span>
          <select value={f.state} onChange={(e) => set({ state: e.target.value, counties: [], cities: [], radius: null })}>
            {Object.entries(c.places).sort((x: any, y: any) => x[1].name.localeCompare(y[1].name)).map(([k, v]: any) => <option key={k} value={k}>{v.name}</option>)}
          </select></label>
        <View r={rec} retry={reloadRec} loading="Ranking counties">
          {(d) => d.counties.length ? (
            <ul className="or-recs" aria-label="Recommended counties">
              {d.counties.map((x: any, i: number) => (
                <li key={x.county}>
                  <label className="or-cb"><input type="checkbox" checked={f.counties.includes(x.county)} onChange={() => set({ counties: toggle(f.counties, x.county) })} />
                    <span><strong>{i + 1}. {x.county} County</strong>{x.exploratory ? <span className="or-pill">Exploratory</span> : null}<br /><span className="or-muted small">{x.reasons.join(' · ')}</span></span></label>
                </li>
              ))}
            </ul>
          ) : <p className="or-muted small">No county data for {stateName} yet: search the whole state, or pick counties on the map below.</p>}
        </View>
        <p className="small"><strong>Searching:</strong> {where}</p>
      </fieldset>

      <fieldset className="or-q">
        <legend><span className="or-qn">2</span> Who? <span className="or-muted small">({f.industries.length} of up to 10)</span></legend>
        <View r={rec} retry={reloadRec} loading="Ranking industries">
          {(d) => (
            <ul className="or-recs two" aria-label="Ranked industries">
              {d.industries.map((x: any) => (
                <li key={x.key}>
                  <label className="or-cb"><input type="checkbox" checked={f.industries.includes(x.key)} disabled={!f.industries.includes(x.key) && f.industries.length >= 10} onChange={() => set({ industries: toggle(f.industries, x.key) })} />
                    <span><strong>{x.label}</strong><br /><span className="or-muted small">{x.why}</span></span></label>
                </li>
              ))}
            </ul>
          )}
        </View>
      </fieldset>

      <fieldset className="or-q">
        <legend><span className="or-qn">3</span> How many?</legend>
        <div className="or-seg" role="group" aria-label="How many leads">
          {COUNTS.map((n) => <button key={n} type="button" className={!custom && count === n ? 'on' : 'secondary'} aria-pressed={!custom && count === n} onClick={() => { setCustom(false); setCount(n); }}>{n}</button>)}
          <button type="button" className={custom ? 'on' : 'secondary'} aria-pressed={custom} onClick={() => setCustom(true)}>Custom</button>
        </div>
        {custom ? <label className="or-field"><span>Custom count</span><input type="number" min={1} max={30000} value={count} onChange={(e) => setCount(Math.max(1, Math.min(30000, Number(e.target.value) || 1)))} /></label> : null}
        <Toggle on={split} onChange={setSplit} label="Split across industries" disabled={f.industries.length < 2} />
        {split && f.industries.length > 1 ? <p className="small or-muted">{f.industries.map((k, i) => `${label(k)} ${shares[i]}`).join(' · ')} (one search each)</p> : null}
      </fieldset>

      {needsSignal ? (
        <fieldset className="or-q">
          <legend><span className="or-qn">4</span> Which signal?</legend>
          <div className="or-grid2">
            <label className="or-field"><span>Date</span><input type="date" value={sig.date} onChange={(e) => setSig({ ...sig, date: e.target.value })} /></label>
            <label className="or-field"><span>Type</span><select value={sig.kind} onChange={(e) => setSig({ ...sig, kind: e.target.value })}>{(f.mode === 'high_demand' ? ['weather_warning', 'documented_impact'] : ['opening', 'expansion', 'new_service']).map((k) => <option key={k} value={k}>{label(k)}</option>)}</select></label>
            <label className="or-field"><span>Source URL</span><input type="url" value={sig.url} onChange={(e) => setSig({ ...sig, url: e.target.value })} placeholder="https://…" /></label>
            <label className="or-field"><span>What happened</span><input value={sig.description} onChange={(e) => setSig({ ...sig, description: e.target.value })} /></label>
          </div>
        </fieldset>
      ) : null}

      <details className="or-adv">
        <summary>Advanced</summary>
        <label className="or-field"><span>Place extract</span>
          <select value={file} onChange={(e) => setFile(e.target.value)}>
            {c.extracts.map((e: any) => <option key={e.file} value={e.file}>{e.file} · {e.records.toLocaleString()} places · {e.source}</option>)}
          </select></label>
        <p className="or-muted small">City and radius: use the Territory map below (pick cities, or drop a radius). {f.cities.length || f.radius ? <button type="button" className="link" onClick={() => set({ cities: [], radius: null })}>Clear city and radius</button> : null}</p>
      </details>

      <button type="button" className="or-go" disabled={a.busy || !f.industries.length || !file || (needsSignal && (!sig.date || !sig.url || !sig.description))} onClick={start}>
        {a.busy ? 'Starting…' : !f.industries.length ? 'Choose at least one industry' : !file ? 'Load or pull an extract first' : `Find ${count} leads`}
      </button>
      {a.node}
    </section>
  );
}

/** Sources (#75): the loaded extracts and "Pull fresh leads" from
 *  OpenStreetMap or the Google Maps scraper worker, with Advanced details. */
export function Sources({ c, f, onPulled }: { c: any; f: FindState; onPulled: (file: string) => void }) {
  const [r, reload] = useResource<any>('/api/lie/extracts/pulls');
  const [src, setSrc] = useState<'osm' | 'gmaps'>('osm');
  const [city, setCity] = useState('');
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const a = useAction();
  const running = r.state === 'ready' && r.data.pulls.some((p: any) => p.status === 'queued' || p.status === 'running');
  useEffect(() => { if (!running) return; const t = setInterval(reload, 4000); return () => clearInterval(t); }, [running, reload]);
  useEffect(() => {
    if (r.state !== 'ready') return;
    const fresh = r.data.pulls.find((p: any) => p.status === 'completed' && p.file && !seen.has(p.id) && Date.now() - new Date(p.finished_at).getTime() < 10 * 60_000);
    if (fresh) { setSeen(new Set([...seen, fresh.id])); onPulled(fresh.file); }
  }, [r, seen, onPulled]);
  const av = r.state === 'ready' ? r.data.available : null;
  const pull = () => void a.run(async () => {
    const x = await post('/api/lie/extracts/pull', { source: src, state: f.state, city: city.trim() || (f.cities[0] ?? null), radius: f.radius && f.radius.miles <= 50 && !(f.radius.lat === 0 && f.radius.lng === 0) ? { lat: f.radius.lat, lng: f.radius.lng, miles: f.radius.miles } : null, industries: f.industries.slice(0, 10) });
    reload();
    return x;
  }, 'Pull started. It runs in the background; the new extract is selected when it finishes.');
  return (
    <section className="or-card" aria-labelledby="src-h">
      <h2 id="src-h" className="or-h2">Sources</h2>
      <ul className="or-plain small">
        {c.extracts.length ? c.extracts.map((e: any) => <li key={e.file}><span><strong>{e.file}</strong> · {e.records.toLocaleString()} places · {e.source} {e.release}</span><span className="or-muted">{e.region}</span></li>) : <li>No extract loaded yet. Pull one below, or run the extract script.</li>}
      </ul>
      <div className="or-pull">
        <label className="or-field"><span>Pull fresh leads from</span>
          <select value={src} onChange={(e) => setSrc(e.target.value as 'osm' | 'gmaps')}>
            <option value="osm">OpenStreetMap (Overpass){av && !av.osm.on ? ' · off' : ''}</option>
            <option value="gmaps">Google Maps scraper (owner){av && !av.gmaps.on ? ' · off' : ''}</option>
          </select></label>
        <label className="or-field"><span>City (optional)</span><input value={city} onChange={(e) => setCity(e.target.value)} placeholder={f.cities[0] ?? 'Whole state'} /></label>
        <button type="button" className="secondary" disabled={a.busy || !f.industries.length || (av ? !av[src].on : true)} onClick={pull}>{!f.industries.length ? 'Choose industries above' : `Pull ${f.industries.length} ${f.industries.length === 1 ? 'industry' : 'industries'} in ${f.state}`}</button>
      </div>
      {av && !av[src].on ? <p className="or-muted small">Off: {av[src].why}. The owner switches it on in Settings → Integrations.</p> : null}
      {a.node}
      <View r={r} retry={reload}>
        {(d) => d.pulls.length ? (
          <ul className="or-plain small" aria-label="Recent pulls">
            {d.pulls.slice(0, 5).map((p: any) => (
              <li key={p.id}><span>{p.source === 'osm' ? 'OpenStreetMap' : 'Google Maps'} · {p.params.city ?? p.params.state} · {p.params.industries.map(label).join(', ')}</span>
                <span className={p.status === 'failed' ? 'or-err' : 'or-muted'}>{p.status === 'completed' ? `✓ ${p.records} places (${p.with_phone} with phone, ${p.with_website} with website) · ${when(p.finished_at)}` : p.status === 'failed' ? `Failed: ${p.error}` : label(p.status)}</span></li>
            ))}
          </ul>
        ) : null}
      </View>
      <details className="or-adv">
        <summary>Advanced</summary>
        {av ? <ul className="or-plain small">
          <li><span>Overpass mirrors</span><span className="or-muted">{av.osm.on ? av.osm.mirrors.join(', ') : av.osm.why}</span></li>
          <li><span>Maps scraper worker</span><span className="or-muted">{av.gmaps.on ? av.gmaps.worker : av.gmaps.why}</span></li>
        </ul> : null}
        <SourceNote c={c} />
      </details>
    </section>
  );
}
