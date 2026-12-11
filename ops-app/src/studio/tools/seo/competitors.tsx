import { useState } from 'react';
import { View, del, post, useAction, useResource } from '../../../lib';
import { Row } from '../../parts';
import { B, Note, Section, shortUrl, type Any } from './common';

// Competitors: recorded competitors and the gaps found in comparable rank
// observations and audits (same source and date window; same method).

export function SeoCompetitors({ projectId }: { projectId: string }) {
  const [r, reload] = useResource<Any>(`${B}/projects/${projectId}/competitors`);
  const a = useAction();
  const [f, setF] = useState({ url: '', name: '' });
  return (
    <View r={r} retry={reload} loading="Loading competitors">
      {(d) => (
        <>
          <Section id="seo-comp" title="Competitors">
            {d.competitors.length ? (
              <ul className="ws-rows ws-card">
                {d.competitors.map((c: Any) => (
                  <li key={c.id}><Row title={c.name} support={`${shortUrl(c.url)} · ${c.audited ? 'audited' : 'not audited'} · ${c.rankObservations} rank observation(s)`}
                    end={<>
                      <button type="button" className="secondary sm" aria-label={`Audit ${c.name}`} disabled={a.busy} onClick={() => void a.run(() => post<Any>(`${B}/sites/${c.id}/audits`, { strategy: 'mobile' }), (x) => (x.status === 'completed' ? `Audited ${c.name}: score ${x.score}.` : { ok: false, text: x.reason ?? 'Not measured.' })).then(reload)}>Audit</button>
                      {d.canRemove && !c.audited && !c.rankObservations ? <button type="button" className="secondary sm" aria-label={`Remove ${c.name}`} disabled={a.busy} onClick={() => void a.run(() => del(`${B}/sites/${c.id}`), 'Removed.').then(reload)}>Remove</button> : null}
                    </>} /></li>
                ))}
              </ul>
            ) : <Note>No competitors recorded.</Note>}
            <form className="seo-form" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); void a.run(() => post(`${B}/projects/${projectId}/sites`, { role: 'competitor', url: f.url.trim(), name: f.name.trim() }), 'Competitor added.').then((x) => { if (x) { setF({ url: '', name: '' }); reload(); } }); }}>
              <div className="pair">
                <label>Competitor name<input required maxLength={200} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
                <label>Website<input type="url" required value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></label>
              </div>
              <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" className="secondary" disabled={a.busy}>Add competitor</button></div>
            </form>
            {a.node}
          </Section>
          <Section id="seo-gaps" title="Gaps">
            {d.gaps.length ? (
              <ul className="ws-rows ws-card">{d.gaps.map((g: Any, i: number) => <li key={i}><Row title={g.title} support={`${g.detail}${g.evidence.source ? ` · ${g.evidence.source}, ${g.evidence.observedOn}` : ''}`} /></li>)}</ul>
            ) : <Note>No gaps found in comparable data. Gaps appear when the client and a competitor have rank observations from the same source within 7 days, or audits measured the same way.</Note>}
            {d.notComparable.length ? <details className="seo-issue"><summary><span className="ws-row-support" style={{ marginTop: 0 }}>{d.notComparable.length} pair(s) not compared, and why</span></summary><ul className="seo-steps">{d.notComparable.map((t: string) => <li key={t}>{t}</li>)}</ul></details> : null}
          </Section>
        </>
      )}
    </View>
  );
}
