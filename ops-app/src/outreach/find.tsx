import { useMemo, useState } from 'react';
import { View, label, post, useAction, useResource, when } from '../lib';
import { ManualProspect, NewSearch, RecentRuns, RunMonitor, SourceNote, lieStore, type SearchPreset } from '../lie';
import { OIcon } from './icons';
import { Crumbs, Toggle } from './ui';
import { STATE_FIPS, USMap, useAtlas, type County, type MapCircle, type Status } from './map';
import { CityRadius, type RadiusValue } from './radius';
import { Locked, useDialing } from './perm';

// Find leads (master brief §4): the three grouped search methods, the
// interactive US map (state → county, multi-county selection, county
// search, coverage colors from real campaign progress, a separate demand
// overlay), then the existing LIE search form, progress and history.
// Searches run on the loaded place extract; no live provider is called.

/* eslint-disable @typescript-eslint/no-explicit-any */
const METHODS: Array<{ mode: string; icon: 'search' | 'flame' | 'trend'; tone: string; title: string; lead: string; sub: string }> = [
  { mode: 'free_scrape', icon: 'search', tone: 'ink', title: 'Free scrape', lead: 'Find businesses with existing problems across an entire territory.', sub: 'Websites, SEO, marketing, automation and customer experience.' },
  { mode: 'high_demand', icon: 'flame', tone: 'gold', title: 'High demand', lead: 'Find businesses in industries experiencing a sudden increase in demand.', sub: 'Weather events, seasonal demand and local market changes.' },
  { mode: 'growth_signals', icon: 'trend', tone: 'green', title: 'Growth signals', lead: 'Find businesses that are opening, expanding, hiring or launching new services.', sub: 'Businesses that may be ready to invest in growth.' },
];
const RUN_KEY = 'lie.activeRun';

export default function FindLeadsPage() {
  const dial = useDialing();
  // Staff without "Create lead searches" see the map and coverage, and a
  // plain explanation instead of the search methods and the search form.
  const searches = dial.can('create_lead_searches');
  const [cat, reloadCat] = useResource<any>(searches ? '/api/lie/catalog' : null);
  const [mode, setMode] = useState('free_scrape');
  const [focus, setFocus] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [campaignId, setCampaignId] = useState('');
  const [showDemand, setShowDemand] = useState(false);
  const [signal, setSignal] = useState<SearchPreset['signal']>(null);
  const [industries, setIndustries] = useState<string[]>([]);
  const [cities, setCities] = useState<string[]>([]);
  const [radius, setRadius] = useState<RadiusValue | null>(null);
  const [zoom, setZoom] = useState<MapCircle | null>(null);
  const [active, setActive] = useState<string | null>(() => lieStore.get(RUN_KEY));
  const choose = (id: string | null) => { lieStore.set(RUN_KEY, id); setActive(id); };
  const radiusOk = radius && radius.miles >= 0.5 && radius.miles <= 100 && !(radius.lat === 0 && radius.lng === 0) ? radius : null;
  const preset: SearchPreset = { mode, state: focus ?? undefined, counties: selected, signal, industries, cities, radius: radiusOk };
  const pickMethod = (m: string) => { setMode(m); if (m === 'free_scrape') setSignal(null); document.getElementById('lie-new')?.scrollIntoView({ block: 'start' }); };
  return (
    <div className="or">
      <Crumbs items={[['Outreach', '/app/outreach'], ['Find leads', null]]} />
      <div className="or-find">
        {!searches ? (
          <section className="or-group" aria-labelledby="fm-h">
            <h2 id="fm-h">Search method</h2>
            <Locked need="create_lead_searches" what="Starting lead searches">
              {dial.can('business_intelligence') && (dial.scope('shared_pool') || dial.scope('neighborhoods')) ? <p><a href="/app/outreach/pool">Open the Lead Pool</a> to review and call what searches already found.</p> : null}
            </Locked>
          </section>
        ) : <section className="or-group" aria-labelledby="fm-h">
          <h2 id="fm-h">Search method</h2>
          <ul className="or-list or-methods">
            {METHODS.map((m) => (
              <li key={m.mode}>
                <button type="button" className={`or-method${mode === m.mode ? ' on' : ''}`} aria-pressed={mode === m.mode} onClick={() => pickMethod(m.mode)}>
                  <span className={`or-ico ${m.tone}`}><OIcon name={m.icon} /></span>
                  <span className="or-row-t"><strong>{m.title}</strong><span className="or-lead">{m.lead}</span><span>{m.sub}</span></span>
                </button>
              </li>
            ))}
          </ul>
          <p className="or-muted small"><a href="/app/outreach/pool">Open the Lead Pool</a> to review, group and call what searches found.</p>
        </section>}
        <Territory focus={focus} setFocus={(s) => { setFocus(s); setSelected([]); setCities([]); setRadius(null); setZoom(null); }} selected={selected} setSelected={setSelected} campaignId={campaignId} setCampaignId={setCampaignId}
          cities={cities} setCities={setCities} radius={radius} setRadius={setRadius} zoom={zoom} setZoom={setZoom}
          showDemand={showDemand} setShowDemand={setShowDemand} canSearch={searches} canRefresh={!dial.limited}
          applyEvent={(e, names) => { setMode('high_demand'); setSignal({ date: (e.starts_at ?? e.fetched_at).slice(0, 10), description: e.headline, url: e.source_url, kind: 'weather_warning' }); setIndustries(e.industries); setSelected(names); document.getElementById('lie-new')?.scrollIntoView({ block: 'start' }); }} />
      </div>
      {searches ? <View r={cat} retry={reloadCat} loading="Loading the lead catalog">
        {(c) => (
          <div className="lie stack or-legacy">
            {focus && !c.places[focus] ? <p className="note warn">No place list is loaded for {focus} yet, so a search there has nothing to screen. The search form below uses the states with a place list ({Object.keys(c.places).join(', ')}).</p> : null}
            <SourceNote c={c} />
            {active ? <RunMonitor id={active} onClose={() => choose(null)} /> : null}
            <NewSearch c={c} onRun={choose} preset={preset} />
            <RecentRuns active={active} onPick={choose} />
            <ManualProspect />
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
