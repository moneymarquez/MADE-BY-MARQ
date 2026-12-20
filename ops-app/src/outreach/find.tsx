import { useCallback, useMemo, useState } from 'react';
import { View, label, post, useAction, useResource, when } from '../lib';
import { ManualProspect, NewSearch, RecentRuns, RunMonitor, lieStore, type SearchPreset } from '../lie';
import { OIcon } from './icons';
import { Crumbs, Toggle } from './ui';
import { STATE_FIPS, USMap, useAtlas, type County, type MapCircle, type Status } from './map';
import { CityRadius, type RadiusValue } from './radius';
import { FindConfig, Sources } from './find-config';
import { Locked, useDialing } from './perm';
import { DncImport } from './owner';
import { Autopilot } from './autopilot';

// Find leads (master brief §4, issue #76 §3). Top row: the four methods
// (Free Scrape, High Demand, Quick Wins, Growth Signals) on the left and a
// configuration panel on the right that updates in place. Then Live search
// results, Sources (extracts and "Pull fresh leads"), the full-width
// Territory map, and the older tools (recent searches, the detailed search
// form, manual entry) in expandable sections. Searches run on a loaded
// extract; pulls are owner/manager actions behind flags.

/* eslint-disable @typescript-eslint/no-explicit-any */
const METHODS: Array<{ mode: string; icon: 'search' | 'flame' | 'trend' | 'star'; tone: string; title: string; lead: string; sub: string }> = [
  { mode: 'free_scrape', icon: 'search', tone: 'ink', title: 'Free scrape', lead: 'Find businesses with existing problems across an entire territory.', sub: 'Websites, SEO, marketing, automation and customer experience.' },
  { mode: 'high_demand', icon: 'flame', tone: 'gold', title: 'High demand', lead: 'Find businesses in industries experiencing a sudden increase in demand.', sub: 'Weather events, seasonal demand and local market changes.' },
  { mode: 'quick_wins', icon: 'star', tone: 'gold', title: 'Quick wins', lead: 'Sole-proprietor visual and trade businesses with a plain, confirmed gap.', sub: 'No website (confirmed by two sources), a broken site, or no way to book online.' },
  { mode: 'growth_signals', icon: 'trend', tone: 'green', title: 'Growth signals', lead: 'Find businesses that are opening, expanding, hiring or launching new services.', sub: 'Businesses that may be ready to invest in growth.' },
];
const RUN_KEY = 'lie.activeRun';
const RUNS_KEY = 'lie.activeRuns';

export default function FindLeadsPage() {
  const dial = useDialing();
  // Staff without "Create lead searches" see the map and coverage, and a
  // plain explanation instead of the search methods and the search form.
  const searches = dial.can('create_lead_searches');
  const [cat, reloadCat] = useResource<any>(searches ? '/api/lie/catalog' : null);
  const [mode, setMode] = useState('quick_wins');
  // The map opens on the US coverage view; the panel searches Arizona (the
  // live East Valley extracts, #76 §0) until a state is picked on either.
  const [focus, setFocus] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [campaignId, setCampaignId] = useState('');
  const [showDemand, setShowDemand] = useState(false);
  const [signal, setSignal] = useState<SearchPreset['signal']>(null);
  const [industries, setIndustries] = useState<string[]>([]);
  const [cities, setCities] = useState<string[]>([]);
  const [radius, setRadius] = useState<RadiusValue | null>(null);
  const [zoom, setZoom] = useState<MapCircle | null>(null);
  const [pulled, setPulled] = useState<string | null>(null);
  const [runs, setRuns] = useState<string[]>(() => { try { const v = JSON.parse(lieStore.get(RUNS_KEY) ?? 'null'); if (Array.isArray(v)) return v.slice(0, 4); } catch { /* ignore */ } const one = lieStore.get(RUN_KEY); return one ? [one] : []; });
  const keepRuns = (ids: string[]) => { const v = ids.slice(0, 4); setRuns(v); lieStore.set(RUNS_KEY, v.length ? JSON.stringify(v) : null); lieStore.set(RUN_KEY, v[0] ?? null); };
  const radiusOk = radius && radius.miles >= 0.5 && radius.miles <= 100 && !(radius.lat === 0 && radius.lng === 0) ? radius : null;
  const state = focus ?? 'AZ';
  const preset: SearchPreset = { mode, state, counties: selected, signal, industries, cities, radius: radiusOk };
  const onPulled = useCallback((file: string) => { setPulled(file); reloadCat(); }, [reloadCat]);
  return (
    <div className="or">
      <Crumbs items={[['Outreach', '/app/outreach'], ['Find leads', null]]} />
      {!searches ? (
        <section className="or-group" aria-labelledby="fm-h">
          <h2 id="fm-h">Search method</h2>
          <Locked need="create_lead_searches" what="Starting lead searches">
            {dial.can('business_intelligence') && (dial.scope('shared_pool') || dial.scope('neighborhoods')) ? <p><a href="/app/outreach/pool">Open the Lead Pool</a> to review and call what searches already found.</p> : null}
          </Locked>
        </section>
      ) : (
        <div className="or-find-top">
          <section className="or-group" aria-labelledby="fm-h">
            <h2 id="fm-h">Search method</h2>
            <ul className="or-list or-methods">
              {METHODS.map((m) => (
                <li key={m.mode}>
                  <button type="button" className={`or-method${mode === m.mode ? ' on' : ''}`} aria-pressed={mode === m.mode} onClick={() => { setMode(m.mode); if (m.mode === 'free_scrape' || m.mode === 'quick_wins') setSignal(null); }}>
                    <span className={`or-ico ${m.tone}`}><OIcon name={m.icon} /></span>
                    <span className="or-row-t"><strong>{m.title}</strong><span className="or-lead">{m.lead}</span><span>{m.sub}</span></span>
                    {mode === m.mode ? <span className="or-tick" aria-hidden="true"><OIcon name="check" size={18} /></span> : null}
                  </button>
                </li>
              ))}
            </ul>
            <p className="or-muted small">New leads wait in <a href="/app/outreach/calls">Approvals on the Calls page</a> before anyone dials them.</p>
          </section>
          <View r={cat} retry={reloadCat} loading="Loading the lead catalog">
            {(c) => <FindConfig c={c} preferFile={pulled}
              f={{ mode, state, counties: selected, industries, cities, radius: radiusOk }}
              set={(p) => {
                if (p.state !== undefined) { setFocus(p.state); setZoom(null); }
                if (p.counties !== undefined) setSelected(p.counties);
                if (p.industries !== undefined) setIndustries(p.industries);
                if (p.cities !== undefined) setCities(p.cities);
                if (p.radius !== undefined) setRadius(p.radius);
              }}
              onStarted={(ids) => keepRuns([...ids, ...runs])} />}
          </View>
        </div>
      )}
      {searches && runs.length ? (
        <section className="or-group" aria-labelledby="lr-h">
          <h2 id="lr-h">Live search results</h2>
          <div className="lie stack or-legacy">{runs.map((id) => <RunMonitor key={id} id={id} onClose={() => keepRuns(runs.filter((x) => x !== id))} />)}</div>
        </section>
      ) : null}
      {searches ? <View r={cat} retry={reloadCat}>{(c) => <Sources c={c} f={{ mode, state, counties: selected, industries, cities, radius: radiusOk }} onPulled={onPulled} />}</View> : null}
      {searches ? <Autopilot /> : null}
      <Territory focus={focus} setFocus={(s) => { setFocus(s); setSelected([]); setCities([]); setRadius(null); setZoom(null); }} selected={selected} setSelected={setSelected} campaignId={campaignId} setCampaignId={setCampaignId}
        cities={cities} setCities={setCities} radius={radius} setRadius={setRadius} zoom={zoom} setZoom={setZoom}
        showDemand={showDemand} setShowDemand={setShowDemand} canSearch={searches} canRefresh={!dial.limited}
        applyEvent={(e, names) => { setMode('high_demand'); setSignal({ date: (e.starts_at ?? e.fetched_at).slice(0, 10), description: e.headline, url: e.source_url, kind: 'weather_warning' }); setIndustries(e.industries); setSelected(names); globalThis.scrollTo?.({ top: 0 }); }} />
      {searches ? <View r={cat} retry={reloadCat}>
        {(c) => (
          <div className="lie stack or-legacy">
            <details className="or-card or-more"><summary><strong>Recent searches</strong></summary><RecentRuns active={runs[0] ?? null} onPick={(id) => keepRuns([id, ...runs.filter((x) => x !== id)])} /></details>
            <details className="or-card or-more"><summary><strong>Detailed search form</strong> <span className="or-muted small">every option, including problem filters and run limits</span></summary><NewSearch c={c} onRun={(id) => keepRuns([id, ...runs])} preset={preset} /></details>
            <ManualProspect />
            {dial.role === 'owner' ? <DncCard /> : null}
          </div>
        )}
      </View> : null}
    </div>
  );
}

function Territory({ focus, setFocus, selected, setSelected, campaignId, setCampaignId, showDemand, setShowDemand, applyEvent, canSearch, canRefresh, cities, setCities, radius, setRadius, zoom, setZoom }: {
  focus: string | null; setFocus: (s: string | null) => void; selected: string[]; setSelected: (s: string[]) => void; campaignId: string; setCampaignId: (s: string) => void;
  cities: string[]; setCities: (c: string[]) => void; radius: RadiusValue | null; setRadius: (r: RadiusValue | null) => void; zoom: MapCircle | null; setZoom: (z: MapCircle | null) => void;
  showDemand: boolean; setShowDemand: (v: boolean) => void; applyEvent: (e: any, countyNames: string[]) => void; canSearch: boolean; canRefresh: boolean;
}) {
  const atlas = useAtlas();
  const [us] = useResource<any>(`/api/lie/coverage${campaignId ? `?campaignId=${campaignId}` : ''}`);
  const [cov] = useResource<any>(focus ? `/api/lie/coverage?state=${focus}${campaignId ? `&campaignId=${campaignId}` : ''}` : null);
  const [dem, reloadDem] = useResource<any>(focus && showDemand ? `/api/lie/demand?state=${focus}` : null);
  const [q, setQ] = useState('');
  const [picking, setPicking] = useState(false);
  const [places] = useResource<any>(focus ? `/api/lie/places?state=${focus}&limit=2000` : null);
  const placeData = places.state === 'ready' ? places.data : null;
  const points = useMemo(() => (placeData?.places ?? []).filter((p: any) => p.lat !== null).map((p: any) => ({ name: p.name, lat: p.lat, lng: p.lng })), [placeData]);
  const a = useAction();
  const stateStatus = useMemo(() => Object.fromEntries((us.state === 'ready' ? us.data.states : []).map((s: any) => [s.state, s.status as Status])), [us]);
  const countyStatus = useMemo(() => Object.fromEntries((cov.state === 'ready' ? cov.data.counties : []).map((c: any) => [c.county, c.status as Status])), [cov]);
  const demand = useMemo(() => new Set<string>(dem.state === 'ready' && dem.data.enabled ? dem.data.events.flatMap((e: any) => e.county_fips) : []), [dem]);
  const ready = atlas && atlas !== 'error' ? atlas : null;
  const counties = ready && focus ? ready.counties.filter((c) => c.state === focus) : [];
  const toggle = (c: County) => setSelected(selected.includes(c.name) ? selected.filter((x) => x !== c.name) : [...selected, c.name]);
  const search = () => {
    const hit = (ready?.counties ?? []).find((c) => (!focus || c.state === focus) && c.name.toLowerCase() === q.trim().toLowerCase().replace(/ county$/, ''));
    if (!hit) { a.setMsg({ ok: false, text: `No county named "${q}"${focus ? ` in ${focus}` : ''}.` }); return; }
    a.setMsg(null);
    if (hit.state !== focus) { setFocus(hit.state); setSelected([hit.name]); } else if (!selected.includes(hit.name)) setSelected([...selected, hit.name]);
    setQ('');
  };
  const nameOf = (fips: string) => ready?.counties.find((c) => c.fips === fips)?.name;
  return (
    <section className="or-card or-territory" aria-labelledby="tm-h">
      <div className="or-split"><h2 id="tm-h" className="or-h2">Territory</h2>
        {focus ? <button type="button" className="secondary sm" onClick={() => setFocus(null)}><OIcon name="back" size={16} /> United States</button> : null}</div>
      <div className="or-dt">
        <label className="or-field"><span>State</span>
          <select value={focus ?? ''} onChange={(e) => setFocus(e.target.value || null)}><option value="">United States</option>{Object.keys(STATE_FIPS).sort().map((s) => <option key={s}>{s}</option>)}</select></label>
        <label className="or-field"><span>Campaign</span>
          <select value={campaignId} onChange={(e) => setCampaignId(e.target.value)}><option value="">All campaigns</option>{cov.state === 'ready' ? cov.data.campaigns.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>) : null}</select></label>
      </div>
      <form className="or-county-search" onSubmit={(e) => { e.preventDefault(); search(); }}>
        <label className="or-field"><span>Find a county</span><input list="or-counties" value={q} onChange={(e) => setQ(e.target.value)} placeholder={focus ? 'County name' : 'County name (any state: pick a state for suggestions)'} /></label>
        <datalist id="or-counties">{counties.map((c) => <option key={c.fips} value={c.name} />)}</datalist>
        <button type="submit" className="secondary">Select</button>
      </form>
      {a.node}
      {atlas === 'error' ? <p className="note warn">The map could not load. Use the state and county fields instead.</p> : !ready ? <p className="or-muted">Loading the map…</p> : (
        <USMap atlas={ready} focus={focus} onFocus={(s) => setFocus(s)} stateStatus={stateStatus} countyStatus={countyStatus} selected={selected} onToggle={toggle} demand={demand}
          points={points} circle={radius && !(radius.lat === 0 && radius.lng === 0) ? radius : null} zoom={focus ? zoom : null}
          onPick={picking ? (lat, lng) => { setRadius({ lat, lng, miles: radius?.miles ?? 10, label: null }); setPicking(false); } : undefined} />
      )}
      {zoom && focus ? <button type="button" className="secondary sm" onClick={() => setZoom(null)}>Show all of {focus}</button> : null}
      <ul className="or-legend" aria-label="Coverage colors">
        <li><span className="sw untouched" /> Untouched</li><li><span className="sw working" /> Researching or working</li><li><span className="sw worked" /> Worked for this campaign</li>
        {showDemand ? <li><span className="sw demand" /> Demand event</li> : null}
      </ul>
      <p className="or-muted small">{cov.state === 'ready' ? cov.data.rule : 'Tap a state to see its counties. A state is never marked worked as a whole.'}</p>
      {focus ? (
        <>
          <p className="small"><strong>Selected in {focus}:</strong> {selected.length ? selected.map((s) => `${s} County`).join(', ') : 'whole state (no county selected)'}{selected.length ? <> · <button type="button" className="link" onClick={() => setSelected([])}>Clear</button></> : null}</p>
          {canSearch ? <CityRadius focus={focus} places={placeData} cities={cities} setCities={setCities} radius={radius} setRadius={setRadius} picking={picking} setPicking={setPicking} setZoom={setZoom} /> : null}
          <details className="or-countylist">
            <summary>Counties in {focus} ({counties.length})</summary>
            <div className="or-checks">{counties.map((c) => <label key={c.fips}><input type="checkbox" checked={selected.includes(c.name)} onChange={() => toggle(c)} /> {c.name} <span className="or-muted small">{label(countyStatus[c.name] ?? 'untouched')}</span></label>)}</div>
          </details>
          <Toggle on={showDemand} onChange={setShowDemand} label="Demand overlay" />
          {showDemand ? (
            <View r={dem} retry={reloadDem}>
              {(d) => !d.enabled ? (
                <div className="note">
                  <p>{d.reason}</p>
                  <ol className="or-steps">{d.setup.map((s: string) => <li key={s}>{s}</li>)}</ol>
                </div>
              ) : (
                <div className="or-demand">
                  {d.fixture ? <p className="or-pill warn">Fixture data (test mode)</p> : null}
                  {canRefresh ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void a.run(async () => { const x = await post('/api/lie/demand/refresh', { state: focus }); reloadDem(); return x; }, (x: any) => `${x.events} events checked.`)}>Refresh demand</button> : null}
                  {d.events.length ? (
                    <ul className="or-plain">
                      {d.events.map((e: any) => (
                        <li key={e.id}>
                          <span><strong>{e.event_type}</strong> · {e.headline}<br /><span className="or-muted small">{when(e.starts_at)} to {when(e.ends_at)} · {e.county_fips.map((f: string) => nameOf(f) ?? f).join(', ')} · fits {e.industries.map(label).join(', ') || 'no mapped trade'} · <a href={e.source_url} target="_blank" rel="noopener noreferrer">Source ↗</a></span></span>
                          {canSearch ? <button type="button" className="secondary sm" onClick={() => applyEvent(e, e.county_fips.map((f: string) => nameOf(f)).filter(Boolean))}>Use for a High demand search</button> : null}
                        </li>
                      ))}
                    </ul>
                  ) : <p className="or-muted">No active events stored for {focus}. Refresh to check.</p>}
                </div>
              )}
            </View>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function DncCard() {
  const [r, reload] = useResource<any>('/api/lie/dnc');
  return <DncImport status={r.state === 'ready' ? r.data : null} onDone={reload} />;
}
