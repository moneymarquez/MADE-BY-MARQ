import { useState } from 'react';
import { View, post, useAction, useAsk, useResource } from '../../../lib';
import { B, Note, Section, shortUrl, when, type Any } from './common';

// Pages: SERP snippet previews from the latest audit, and title/meta drafts
// that the owner or a manager approves. Nothing is published from here.

const TMIN = 30, TMAX = 60, MMIN = 70, MMAX = 160;
const cut = (s: string, n: number) => (s.trim().length > n ? `${s.trim().slice(0, n - 1).trimEnd()}…` : s.trim());

export function Serp({ url, title, meta }: { url: string; title: string | null; meta: string | null }) {
  return (
    <div className="seo-serp" aria-label={`Search result preview for ${shortUrl(url)}`} role="group">
      <div className="u">{shortUrl(url).replace(/\/$/, '').split('/').join(' › ')}</div>
      <div className="t">{title ? cut(title, TMAX) : <span className="seo-muted">(no title)</span>}</div>
      <div className="d">{meta ? cut(meta, MMAX) : <span className="seo-muted">(no description: the search engine picks text from the page)</span>}</div>
    </div>
  );
}

function Len({ n, min, max, what }: { n: number; min: number; max: number; what: string }) {
  const ok = n >= min && n <= max;
  return <span className={`seo-len ${ok ? 'ok' : 'bad'}`}>{what}: {n} characters ({ok ? 'within' : 'outside'} {min}–{max})</span>;
}

export function SeoPages({ projectId }: { projectId: string }) {
  const [r, reload] = useResource<Any>(`${B}/projects/${projectId}/pages`);
  const [draft, setDraft] = useState<{ siteId: string; url: string; title: string; meta: string; rationale: string } | null>(null);
  const a = useAction();
  return (
    <View r={r} retry={reload} loading="Loading pages">
      {(d) => (
        <>
          <Section id="seo-pages" title="Pages in search results">
            <Note>Previews use the latest audit. Drafts need approval by the owner or a manager and are never published from here: apply an approved draft in the site editor, then run the audit again.</Note>
            {d.sites.length && d.sites.some((s: Any) => s.pages.length) ? d.sites.map((s: Any) => (
              <div key={s.id} style={{ marginTop: 12 }}>
                <p className="ws-note" style={{ marginTop: 0 }}>{shortUrl(s.url)} · audit {when(s.audit?.at)} ({s.audit?.provider})</p>
                <ul className="ws-rows ws-card">
                  {s.pages.map((pg: Any) => (
                    <li key={pg.url} style={{ padding: '12px 0', display: 'grid', gap: 8 }}>
                      <Serp url={pg.url} title={pg.title} meta={pg.meta} />
                      {pg.check ? <span><Len n={pg.check.title.length} min={TMIN} max={TMAX} what="Title" /> · <Len n={pg.check.meta.length} min={MMIN} max={MMAX} what="Description" /></span> : <span className="seo-muted seo-small">Title and description were not measured by this provider.</span>}
                      <div><button type="button" className="secondary sm" aria-label={`Draft a new title and description for ${shortUrl(pg.url)}`} onClick={() => setDraft({ siteId: s.id, url: pg.url, title: pg.title ?? '', meta: pg.meta ?? '', rationale: '' })}>Draft edit</button></div>
                    </li>
                  ))}
                </ul>
              </div>
            )) : <Note>No audited pages yet. Run an audit in Audits.</Note>}
          </Section>
          {draft ? (
            <section className="ws-card" aria-labelledby="seo-draft-h">
              <h2 id="seo-draft-h">Draft for {shortUrl(draft.url)}</h2>
              <form className="seo-form" onSubmit={(e) => { e.preventDefault(); void a.run(() => post(`${B}/projects/${projectId}/drafts`, { siteId: draft.siteId, pageUrl: draft.url, proposedTitle: draft.title, proposedMeta: draft.meta, rationale: draft.rationale || null }), 'Draft saved. Submit it for approval below.').then((x) => { if (x) { setDraft(null); reload(); } }); }}>
                <label>Title<input required maxLength={300} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
                <Len n={draft.title.trim().length} min={TMIN} max={TMAX} what="Title" />
                <label>Meta description<textarea required maxLength={600} value={draft.meta} onChange={(e) => setDraft({ ...draft, meta: e.target.value })} /></label>
                <Len n={draft.meta.trim().length} min={MMIN} max={MMAX} what="Description" />
                <label>Why (optional)<input maxLength={2000} value={draft.rationale} onChange={(e) => setDraft({ ...draft, rationale: e.target.value })} /></label>
                <Serp url={draft.url} title={draft.title} meta={draft.meta} />
                <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" disabled={a.busy}>Save draft</button><button type="button" className="secondary" onClick={() => setDraft(null)}>Cancel</button></div>
              </form>
            </section>
          ) : null}
          {a.node}
          <Drafts d={d} reload={reload} />
        </>
      )}
    </View>
  );
}

const STATUS: Record<string, string> = { draft: 'Draft', submitted: 'Waiting for approval', approved: 'Approved: apply it in the site editor', rejected: 'Rejected', withdrawn: 'Withdrawn' };

function Drafts({ d, reload }: { d: Any; reload: () => void }) {
  const a = useAction();
  const q = useAsk();
  const act = async (x: Any, action: string) => {
    let note: string | null = null;
    if (action === 'approve' || action === 'reject') {
      const v = await q.ask({ title: `${action === 'approve' ? 'Approve' : 'Reject'} draft for ${shortUrl(x.page_url)}`, body: action === 'approve' ? 'Approving does not publish anything. Someone applies it in the site editor.' : undefined, fields: [{ name: 'note', label: 'Note (optional)', type: 'textarea' }], confirmLabel: action === 'approve' ? 'Approve' : 'Reject' });
      if (!v) return;
      note = String(v.note || '') || null;
    }
    await a.run(() => post(`${B}/drafts/${x.id}`, { action, ...(note !== null ? { note } : {}), expectedVersion: x.version }), 'Saved.').then(reload);
  };
  return (
    <Section id="seo-drafts" title="Title and description drafts">
      {d.drafts.length ? (
        <ul className="ws-rows ws-card">
          {d.drafts.map((x: Any) => (
            <li key={x.id} style={{ padding: '12px 0', display: 'grid', gap: 8 }}>
              <span className="ws-row-title">{shortUrl(x.page_url)} · {STATUS[x.status]}</span>
              <span className="ws-row-support">By {x.author}{x.decided ? ` · decided by ${x.decided}` : ''}{x.decision_note ? `: ${x.decision_note}` : ''}{x.current_source ? ` · was “${x.current_title ?? '(none)'}” (${x.current_source})` : ''}</span>
              <Serp url={x.page_url} title={x.proposed_title} meta={x.proposed_meta} />
              <span><Len n={x.check.title.length} min={TMIN} max={TMAX} what="Title" /> · <Len n={x.check.meta.length} min={MMIN} max={MMAX} what="Description" /></span>
              <div className="ws-actions" style={{ marginTop: 0 }}>
                {x.status === 'draft' && (x.mine || d.canDecide) ? <button type="button" className="sm" disabled={a.busy} onClick={() => void act(x, 'submit')}>Submit for approval</button> : null}
                {x.status === 'submitted' && d.canDecide ? <><button type="button" className="sm" disabled={a.busy} onClick={() => void act(x, 'approve')}>Approve</button><button type="button" className="secondary sm" disabled={a.busy} onClick={() => void act(x, 'reject')}>Reject</button></> : null}
                {(x.status === 'draft' || x.status === 'submitted') && (x.mine || d.canDecide) ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void act(x, 'withdraw')}>Withdraw</button> : null}
              </div>
            </li>
          ))}
        </ul>
      ) : <Note>No drafts yet.</Note>}
      {a.node}{q.node}
    </Section>
  );
}
