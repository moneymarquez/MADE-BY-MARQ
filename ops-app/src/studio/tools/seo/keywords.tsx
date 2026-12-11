import { useState } from 'react';
import { View, patch, post, useAction, useResource } from '../../../lib';
import { B, Note, Section, obsText, rankText, shortUrl, today, type Any } from './common';

// Keywords: intent, page mapping, and volume / rank / opportunity only from
// recorded observations (each with its source and date).

const OPP: Record<string, string> = { high: 'High opportunity', medium: 'Medium opportunity', low: 'Low opportunity', hold: 'Hold position', not_measured: 'Not measured' };

export function SeoKeywords({ projectId }: { projectId: string }) {
  const [r, reload] = useResource<Any>(`${B}/projects/${projectId}/keywords`);
  const a = useAction();
  const [geo, setGeo] = useState('');
  return (
    <View r={r} retry={reload} loading="Loading keywords">
      {(d) => (
        <>
          <Section id="seo-kw" title="Keywords">
            {d.keywords.length ? (
              <ul className="ws-rows ws-card">
                {d.keywords.map((k: Any) => <li key={k.id}><Keyword k={k} d={d} reload={reload} /></li>)}
              </ul>
            ) : <Note>No keywords tracked yet.</Note>}
          </Section>
          <div className="seo-grid two">
            <AddKeyword projectId={projectId} d={d} reload={reload} />
            <Section id="seo-kw-measure" title="Measure">
              {d.provider.available ? (
                <form className="seo-form" onSubmit={(e) => { e.preventDefault(); void a.run(() => post<Any>(`${B}/projects/${projectId}/keywords/check`, { geoLocations: geo.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 9) }), (x) => `Recorded ${x.observations} observation(s) from the test provider.`).then(reload); }}>
                  <p className="ws-note" style={{ marginTop: 0 }}>{d.provider.reason}</p>
                  <label>Local (geo) rank points, comma separated (optional)<input value={geo} onChange={(e) => setGeo(e.target.value)} placeholder="Downtown, North side" /></label>
                  <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" disabled={a.busy || !d.keywords.length}>Check volume and rank</button></div>
                </form>
              ) : <p className="ws-note" style={{ marginTop: 0 }}>{d.provider.reason}</p>}
              {a.node}
              <RecordObservation projectId={projectId} d={d} reload={reload} />
            </Section>
          </div>
        </>
      )}
    </View>
  );
}

function Keyword({ k, d, reload }: { k: Any; d: Any; reload: () => void }) {
  const a = useAction();
  const [map, setMap] = useState<string | null>(null);
  const trend = k.rank && k.previousRank && k.rank.value.rank != null && k.previousRank.value.rank != null ? k.previousRank.value.rank - k.rank.value.rank : null;
  return (
    <div className="ws-row" style={{ display: 'block' }}>
      <span className="ws-row-title">{k.keyword}{k.location ? ` · ${k.location}` : ''}</span>
      <span className="ws-row-support">Intent: {k.intent} · {OPP[k.opportunity.level]}: {k.opportunity.reason}</span>
      <dl className="seo-kv" style={{ marginTop: 8 }}>
        <dt>Volume</dt><dd>{obsText(k.volume, (v) => `${v.volume} a month`)}</dd>
        <dt>Rank</dt><dd>{obsText(k.rank, rankText)}{trend ? ` (${trend > 0 ? `up ${trend}` : `down ${-trend}`} since ${k.previousRank.observedOn})` : ''}</dd>
        {k.geo.length ? <><dt>Geo rank</dt><dd>{k.geo.slice(0, 6).map((g: Any) => `${g.location}: ${rankText(g.value)} (${g.observedOn})`).join(' · ')}</dd></> : null}
        <dt>Page</dt><dd>{k.targetUrl ? `${shortUrl(k.targetUrl)} · ${k.mapping.text}` : 'No page mapped'}</dd>
      </dl>
      {map === null ? (
        <div className="ws-actions" style={{ marginTop: 8 }}><button type="button" className="secondary sm" aria-label={`Map a page for ${k.keyword}`} onClick={() => setMap(k.targetUrl ?? (d.sites.find((s: Any) => s.role === 'client')?.url ?? 'https://'))}>Map page</button></div>
      ) : (
        <form className="seo-form" style={{ marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); void a.run(() => patch(`${B}/keywords/${k.id}`, { targetUrl: map.trim() || null, expectedVersion: k.version }), 'Page mapped.').then(() => { setMap(null); reload(); }); }}>
          <label>Page for “{k.keyword}”<input type="url" value={map} onChange={(e) => setMap(e.target.value)} /></label>
          <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" className="sm" disabled={a.busy}>Save</button><button type="button" className="secondary sm" onClick={() => setMap(null)}>Cancel</button></div>
        </form>
      )}
      {a.node}
    </div>
  );
}

function AddKeyword({ projectId, d, reload }: { projectId: string; d: Any; reload: () => void }) {
  const a = useAction();
  const blank = { keyword: '', intent: 'local', location: '', targetUrl: '' };
  const [f, setF] = useState(blank);
  return (
    <Section id="seo-kw-add" title="Track a keyword">
      <form className="seo-form" onSubmit={(e) => { e.preventDefault(); void a.run(() => post(`${B}/projects/${projectId}/keywords`, { keyword: f.keyword.trim(), intent: f.intent, location: f.location.trim() || null, targetUrl: f.targetUrl.trim() || null }), 'Keyword added.').then((x) => { if (x) { setF(blank); reload(); } }); }}>
        <label>Keyword<input required maxLength={200} value={f.keyword} onChange={(e) => setF({ ...f, keyword: e.target.value })} /></label>
        <div className="pair">
          <label>Intent<select value={f.intent} onChange={(e) => setF({ ...f, intent: e.target.value })}>{d.intents.map((i: string) => <option key={i} value={i}>{i}</option>)}</select></label>
          <label>Location (optional)<input maxLength={200} value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></label>
        </div>
        <label>Mapped page (optional)<input type="url" value={f.targetUrl} onChange={(e) => setF({ ...f, targetUrl: e.target.value })} /></label>
        <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" disabled={a.busy}>Add keyword</button></div>
      </form>
      {a.node}
    </Section>
  );
}

/** A person records a rank or volume measured elsewhere, with its source. */
function RecordObservation({ projectId, d, reload }: { projectId: string; d: Any; reload: () => void }) {
  const a = useAction();
  const own = d.sites.filter((s: Any) => s.role === 'client' || s.role === 'competitor');
  const [f, setF] = useState({ kind: 'keyword_rank', keywordId: '', siteId: '', rank: '', depth: '100', volume: '', location: '', observedOn: today(), source: '' });
  if (!d.keywords.length) return null;
  const submit = () => {
    const value = f.kind === 'keyword_volume' ? { volume: Number(f.volume) } : { rank: f.rank ? Number(f.rank) : null, depth: Number(f.depth) };
    return post(`${B}/projects/${projectId}/observations`, { kind: f.kind, keywordId: f.keywordId || d.keywords[0].id, siteId: f.kind === 'keyword_volume' ? null : (f.siteId || own[0]?.id || null), location: f.location.trim() || null, observedOn: f.observedOn, value, source: f.source.trim() });
  };
  return (
    <details className="seo-issue" style={{ marginTop: 16 }}>
      <summary><span className="ws-row-title">Record a measurement by hand</span></summary>
      <form className="seo-form body" onSubmit={(e) => { e.preventDefault(); void a.run(submit, 'Recorded with its source.').then(reload); }}>
        <div className="pair">
          <label>What<select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="keyword_rank">Rank</option><option value="geo_rank">Local (geo) rank</option><option value="keyword_volume">Monthly volume</option></select></label>
          <label>Keyword<select value={f.keywordId || d.keywords[0].id} onChange={(e) => setF({ ...f, keywordId: e.target.value })}>{d.keywords.map((k: Any) => <option key={k.id} value={k.id}>{k.keyword}{k.location ? ` (${k.location})` : ''}</option>)}</select></label>
        </div>
        {f.kind === 'keyword_volume' ? <label>Searches a month<input type="number" min={0} required value={f.volume} onChange={(e) => setF({ ...f, volume: e.target.value })} /></label> : (
          <>
            <label>Site<select value={f.siteId || own[0]?.id || ''} onChange={(e) => setF({ ...f, siteId: e.target.value })}>{own.map((s: Any) => <option key={s.id} value={s.id}>{shortUrl(s.url)}{s.role === 'competitor' ? ' (competitor)' : ''}</option>)}</select></label>
            <div className="pair">
              <label>Position (empty = not found)<input type="number" min={1} max={1000} value={f.rank} onChange={(e) => setF({ ...f, rank: e.target.value })} /></label>
              <label>Results checked<input type="number" min={1} max={1000} required value={f.depth} onChange={(e) => setF({ ...f, depth: e.target.value })} /></label>
            </div>
          </>
        )}
        {f.kind === 'geo_rank' ? <label>Location point<input required maxLength={200} value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></label> : null}
        <div className="pair">
          <label>Measured on<input type="date" required max={today()} value={f.observedOn} onChange={(e) => setF({ ...f, observedOn: e.target.value })} /></label>
          <label>Source<input required minLength={3} maxLength={300} placeholder="Search Console export" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} /></label>
        </div>
        <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" className="secondary" disabled={a.busy}>Record</button></div>
        {a.node}
      </form>
    </details>
  );
}
