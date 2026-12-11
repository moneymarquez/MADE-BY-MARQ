import { Fragment, useState } from 'react';
import { View, post, put, useAction, useResource } from '../../../lib';
import { Mark } from '../../parts';
import { B, Note, Section, rankText, today, type Any } from './common';

// Local SEO: Business Profile and listing accuracy (NAP, categories, photos,
// reviews) from recorded listings with their source, and geo rank
// observations. Nothing here is estimated.

const NAP_TEXT: Record<string, string> = { match: 'matches', mismatch: 'differs', missing: 'missing', no_reference: 'no reference' };

export function SeoLocal({ projectId }: { projectId: string }) {
  const [r, reload] = useResource<Any>(`${B}/projects/${projectId}/local`);
  const a = useAction();
  return (
    <View r={r} retry={reload} loading="Loading local SEO">
      {(d) => (
        <>
          <Section id="seo-local-check" title="Business Profile and listings checklist">
            <ul className="ws-steps ws-card">
              {d.checklist.map((c: Any) => (
                <li key={c.key} className={c.state === 'done' ? 'done' : c.state === 'attention' ? 'next' : 'pending'}>
                  <Mark state={c.state === 'done' ? 'done' : c.state === 'attention' ? 'next' : 'pending'} />
                  <span className="ws-row-text"><span className="ws-row-title">{c.title}</span><span className="ws-row-support">{c.detail}</span></span>
                  <span className={`tag seo-check-${c.state}`}>{c.state === 'done' ? 'Done' : c.state === 'attention' ? 'Needs work' : 'Not recorded'}</span>
                </li>
              ))}
            </ul>
          </Section>
          <div className="seo-grid two">
            <Facts projectId={projectId} facts={d.facts} reload={reload} />
            <Section id="seo-local-geo" title="Local (geo) rank">
              {d.geo.length ? (
                <ul className="ws-rows ws-card">
                  {d.geo.slice(0, 20).map((g: Any) => <li key={g.id}><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">{g.keyword} · {g.location}</span><span className="ws-row-support">{rankText(g.value)} · {g.source} · {g.observedOn}</span></span></div></li>)}
                </ul>
              ) : <Note>No geo rank observations. Record them in Keywords (by hand with a source, or with the test provider for test sites).</Note>}
            </Section>
          </div>
          <Section id="seo-local-listings" title="Recorded listings" actions={d.canSync ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void a.run(() => post<Any>(`${B}/projects/${projectId}/sync`, {}), (x) => x.results.map((y: Any) => `${y.connector}: ${y.outcome}`).join('; ')).then(reload)}>Sync from connectors</button> : undefined}>
            {d.canSync ? <Note>{d.syncNote}</Note> : null}
            {a.node}
            {d.listings.length ? (
              <ul className="ws-rows ws-card">
                {d.listings.map((l: Any) => <li key={l.id}><Listing l={l} reload={reload} /></li>)}
              </ul>
            ) : <Note>No listings recorded.</Note>}
            <ListingForm projectId={projectId} reload={reload} />
          </Section>
        </>
      )}
    </View>
  );
}

function Facts({ projectId, facts, reload }: { projectId: string; facts: Any; reload: () => void }) {
  const a = useAction();
  const [f, setF] = useState({ businessName: facts?.business_name ?? '', address: facts?.address ?? '', phone: facts?.phone ?? '', primaryCategory: facts?.primary_category ?? '', categories: (facts?.categories ?? []).join(', '), source: facts?.source ?? '' });
  const v = (s: string) => s.trim() || null;
  return (
    <Section id="seo-local-facts" title="Business facts">
      <form className="seo-form" onSubmit={(e) => { e.preventDefault(); void a.run(() => put(`${B}/projects/${projectId}/profile`, { businessName: v(f.businessName), address: v(f.address), phone: v(f.phone), primaryCategory: v(f.primaryCategory), categories: f.categories.split(',').map((x: string) => x.trim()).filter(Boolean), source: f.source.trim(), expectedVersion: facts?.version ?? 0 }), 'Business facts saved.').then(reload); }}>
        <span className="hint">The listings are checked against these. Say where they come from.</span>
        <label>Business name<input maxLength={200} value={f.businessName} onChange={(e) => setF({ ...f, businessName: e.target.value })} /></label>
        <label>Address<input maxLength={400} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></label>
        <div className="pair">
          <label>Phone<input type="tel" maxLength={40} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
          <label>Primary category<input maxLength={120} value={f.primaryCategory} onChange={(e) => setF({ ...f, primaryCategory: e.target.value })} /></label>
        </div>
        <label>Other categories (comma separated)<input value={f.categories} onChange={(e) => setF({ ...f, categories: e.target.value })} /></label>
        <label>Source<input required minLength={3} maxLength={300} placeholder="Client intake form" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} /></label>
        <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" disabled={a.busy}>Save facts</button></div>
      </form>
      {a.node}
    </Section>
  );
}

function Listing({ l, reload }: { l: Any; reload: () => void }) {
  const [edit, setEdit] = useState(false);
  return (
    <div className="ws-row" style={{ display: 'block' }}>
      <span className="ws-row-title">{l.platform}{l.nap.consistent ? '' : ' · needs correction'}</span>
      <span className="ws-row-support">{l.source}{l.provider_mode === 'fixture' && !/test/.test(l.source) ? ' (test data)' : ''} · {l.observed_on}</span>
      <dl className="seo-kv" style={{ marginTop: 8 }}>
        {l.nap.fields.map((x: Any) => <Fragment key={x.key}><dt>{x.key === 'name' ? 'Name' : x.key === 'address' ? 'Address' : 'Phone'}</dt><dd>{x.actual ?? '—'} ({NAP_TEXT[x.state]})</dd></Fragment>)}
        <dt>Categories</dt><dd>{l.categories.length ? l.categories.join(', ') : '—'} ({NAP_TEXT[l.nap.category.state]})</dd>
        <dt>Photos</dt><dd>{l.photos_count ?? 'Not recorded'}</dd>
        <dt>Reviews</dt><dd>{l.reviews_count == null ? 'Not recorded' : `${l.reviews_count}${l.rating != null ? `, average ${l.rating}` : ''}`}</dd>
      </dl>
      {l.source_kind === 'owner_entry' ? (edit ? <ListingForm listing={l} reload={() => { setEdit(false); reload(); }} /> : <div className="ws-actions" style={{ marginTop: 8 }}><button type="button" className="secondary sm" aria-label={`Update ${l.platform}`} onClick={() => setEdit(true)}>Update</button></div>) : null}
    </div>
  );
}

function ListingForm({ projectId, listing, reload }: { projectId?: string; listing?: Any; reload: () => void }) {
  const a = useAction();
  const [f, setF] = useState({ platform: listing?.platform ?? 'Google Business Profile', url: listing?.url ?? '', name: listing?.name ?? '', address: listing?.address ?? '', phone: listing?.phone ?? '', categories: (listing?.categories ?? []).join(', '),
    photosCount: listing?.photos_count?.toString() ?? '', reviewsCount: listing?.reviews_count?.toString() ?? '', rating: listing?.rating?.toString() ?? '', source: '', observedOn: today() });
  const n = (s: string) => (s.trim() === '' ? null : Number(s));
  const body = () => ({ platform: f.platform.trim(), url: f.url.trim() || null, name: f.name.trim() || null, address: f.address.trim() || null, phone: f.phone.trim() || null, categories: f.categories.split(',').map((x: string) => x.trim()).filter(Boolean),
    photosCount: n(f.photosCount), reviewsCount: n(f.reviewsCount), rating: n(f.rating), source: f.source.trim(), observedOn: f.observedOn });
  const form = (
    <form className="seo-form" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); void a.run(() => (listing ? put(`${B}/listings/${listing.id}`, { ...body(), expectedVersion: listing.version }) : post(`${B}/projects/${projectId}/listings`, body())), listing ? 'Listing updated.' : 'Listing recorded.').then((x) => { if (x) reload(); }); }}>
      <div className="pair">
        <label>Platform<input required maxLength={80} value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })} /></label>
        <label>Listing address (URL)<input type="url" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></label>
      </div>
      <label>Name as listed<input maxLength={200} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label>Address as listed<input maxLength={400} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></label>
      <div className="pair">
        <label>Phone as listed<input maxLength={40} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
        <label>Categories (comma separated)<input value={f.categories} onChange={(e) => setF({ ...f, categories: e.target.value })} /></label>
      </div>
      <div className="pair">
        <label>Photos<input type="number" min={0} value={f.photosCount} onChange={(e) => setF({ ...f, photosCount: e.target.value })} /></label>
        <label>Reviews<input type="number" min={0} value={f.reviewsCount} onChange={(e) => setF({ ...f, reviewsCount: e.target.value })} /></label>
      </div>
      <div className="pair">
        <label>Average rating<input type="number" min={1} max={5} step={0.1} value={f.rating} onChange={(e) => setF({ ...f, rating: e.target.value })} /></label>
        <label>Checked on<input type="date" required max={today()} value={f.observedOn} onChange={(e) => setF({ ...f, observedOn: e.target.value })} /></label>
      </div>
      <label>Source<input required minLength={3} maxLength={300} placeholder="Checked the live profile" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} /></label>
      <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" className="secondary" disabled={a.busy}>{listing ? 'Save listing' : 'Record listing'}</button></div>
      {a.node}
    </form>
  );
  if (listing) return form;
  return <details className="seo-issue" style={{ marginTop: 12 }}><summary><span className="ws-row-title">Record a listing</span></summary>{form}</details>;
}
