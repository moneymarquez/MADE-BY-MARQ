import { useState } from 'react';
import { View, patch, post, useAction, useAsk, useResource } from '../../../lib';
import { Bar, Row } from '../../parts';
import { B, Note, Section, Sev, Switch, shortUrl, when, type Any } from './common';

// Client Overview: score per site (with the previous comparable score),
// open issues by severity, keywords, listings, attention and monitors.

const KIND_LABEL: Record<string, string> = { broken_links: 'Broken links', indexing: 'Indexing', performance: 'Performance (LCP, CLS, TBT)', content_changes: 'Content changes', rank: 'Keyword rank' };

export function SeoOverview({ projectId, go }: { projectId: string; go: (tab: string) => void }) {
  const [r, reload] = useResource<Any>(`${B}/projects/${projectId}/overview`);
  return (
    <View r={r} retry={reload} loading="Loading SEO overview">
      {(d) => (
        <>
          <div className="seo-grid two">
            <Section id="seo-ov-sites" title="Technical score">
              {d.sites.filter((s: Any) => s.role === 'client').length ? (
                <ul className="ws-rows ws-card">
                  {d.sites.filter((s: Any) => s.role === 'client').map((s: Any) => (
                    <li key={s.id}>
                      <div className="ws-row" style={{ display: 'block' }}>
                        <span className="ws-row-title">{shortUrl(s.url)}</span>
                        <span className="ws-row-support">
                          {!s.latest ? 'Not audited yet' : s.latest.status === 'completed'
                            ? `Score ${s.latest.score}${s.latest.previousScore != null ? ` (previous comparable audit ${s.latest.previousScore})` : ''} · ${when(s.latest.at)} · ${s.latest.methodKey}`
                            : `Not measured: ${s.latest.reason}`}
                        </span>
                        {s.latest?.status === 'completed' ? <Bar percent={s.latest.score} label={`Technical score for ${shortUrl(s.url)}`} /> : null}
                        {s.measuredBy === 'none' ? <span className="ws-row-support">{s.measureNote}</span> : null}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : <Note>No website recorded. <button type="button" className="secondary sm" onClick={() => go('audits')}>Add the client’s website</button></Note>}
            </Section>
            <Section id="seo-ov-issues" title="Issues">
              <p className="seo-lead"><b>{d.issues.open}</b> open ({d.issues.delegated} delegated), <b>{d.issues.resolved}</b> resolved by re-audit.</p>
              <ul className="ws-mini">{d.issues.bySeverity.map((x: Any) => <li key={x.severity}><Sev s={x.severity} /> {x.open} open</li>)}</ul>
              <p className="ws-note">{d.keywords.tracked} keyword(s) tracked, {d.keywords.withRank} with a measured rank · {d.listings} listing(s) recorded.</p>
              <div className="ws-actions"><button type="button" className="secondary sm" onClick={() => go('audits')}>Open audits</button><button type="button" className="secondary sm" onClick={() => go('keywords')}>Open keywords</button></div>
            </Section>
          </div>
          <Attention items={d.attention} canDismiss={d.canManage} reload={reload} />
          <Monitors d={d} reload={reload} projectId={projectId} />
        </>
      )}
    </View>
  );
}

export function Attention({ items, canDismiss, reload }: { items: Any[]; canDismiss: boolean; reload: () => void }) {
  const a = useAction();
  const q = useAsk();
  const dismiss = async (x: Any) => {
    const v = await q.ask({ title: `Dismiss: ${x.title}`, fields: [{ name: 'note', label: 'Why is this not a problem?', type: 'textarea', required: true }], confirmLabel: 'Dismiss' });
    if (v) await a.run(() => post(`${B}/attention/${x.id}/dismiss`, { note: v.note }), 'Dismissed.').then(reload);
  };
  const detail = (x: Any) => {
    const t = x.detail ?? {};
    if (t.metric) return `${t.metric}: ${t.before} → ${t.after} (${t.methodKey})`;
    if (t.keyword) return `${t.keyword}: ${t.before ?? '—'} → ${t.after ?? `not in first ${t.depth}`} (${t.source})`;
    if (t.urls) return t.urls.map(shortUrl).join(', ');
    if (t.reason) return t.reason;
    if (t.evidence) return `${t.evidence.metric}: ${t.evidence.observed} (threshold ${t.evidence.threshold})`;
    if (t.before != null) return `${t.before} → ${t.after}`;
    return '';
  };
  return (
    <Section id="seo-ov-att" title="Needs attention">
      {items.length ? (
        <ul className="ws-rows ws-card">
          {items.map((x) => <li key={x.id}><Row title={x.title} support={`${detail(x)} · ${when(x.createdAt)}`} end={<><Sev s={x.severity} />{canDismiss ? <button type="button" className="secondary sm" aria-label={`Dismiss ${x.title}`} disabled={a.busy} onClick={() => void dismiss(x)}>Dismiss</button> : null}</>} /></li>)}
        </ul>
      ) : <Note>No regressions or monitor problems.</Note>}
      {a.node}{q.node}
    </Section>
  );
}

function Monitors({ d, reload, projectId }: { d: Any; reload: () => void; projectId: string }) {
  const a = useAction();
  const own = d.sites.filter((s: Any) => s.role === 'client');
  const [form, setForm] = useState({ siteId: '', kind: 'performance', cadenceHours: '24' });
  return (
    <Section id="seo-ov-mon" title="Monitoring">
      <Note>Monitors re-run the audit (broken links, indexing, performance, content changes) or re-check keyword ranks on their schedule, only where a provider may measure the site. Regressions become attention items. Owners and managers run due monitors from the SEO dashboard.</Note>
      {d.monitors.length ? (
        <ul className="ws-rows ws-card">
          {d.monitors.map((m: Any) => (
            <li key={m.id} style={{ padding: '8px 0' }}>
              {d.canManage ? (
                <Switch label={`${KIND_LABEL[m.kind]} · ${shortUrl(m.siteUrl)}`} help={`${m.cadenceHours === 24 ? 'Daily' : 'Weekly'} · ${m.lastRunAt ? `last ${when(m.lastRunAt)}: ${m.lastOutcome === 'not_allowed' ? 'cannot run' : m.lastOutcome}${m.lastDetail ? ` (${m.lastDetail})` : ''}` : 'not run yet'}${m.enabled ? ` · next ${when(m.nextRunAt)}` : ''}`}
                  checked={m.enabled} disabled={a.busy} onChange={(v) => void a.run(() => patch(`${B}/monitors/${m.id}`, { enabled: v, expectedVersion: m.version }), v ? 'Monitor on.' : 'Monitor off.').then(reload)} />
              ) : <Row title={`${KIND_LABEL[m.kind]} · ${shortUrl(m.siteUrl)}`} support={`${m.enabled ? 'On' : 'Off'} · ${m.lastRunAt ? `last ${when(m.lastRunAt)}: ${m.lastOutcome}` : 'not run yet'}`} />}
              {d.canManage && m.enabled ? <div className="ws-actions" style={{ marginTop: 4 }}><button type="button" className="secondary sm" aria-label={`Run now: ${KIND_LABEL[m.kind]}`} disabled={a.busy} onClick={() => void a.run(() => post<Any>(`${B}/monitors/${m.id}/run`, {}), (x) => (x.outcome === 'ran' ? `Ran: ${x.detail}` : x.outcome === 'already_ran' ? 'Already ran this minute.' : { ok: false, text: `Cannot run: ${x.detail}` })).then(reload)}>Run now</button></div> : null}
            </li>
          ))}
        </ul>
      ) : <Note>No monitors yet.</Note>}
      {d.canManage && own.length ? (
        <form className="seo-form ws-card" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); void a.run(() => post(`${B}/projects/${projectId}/monitors`, { siteId: form.siteId || own[0].id, kind: form.kind, cadenceHours: Number(form.cadenceHours) }), 'Monitor added.').then(reload); }}>
          <h3>Add a monitor</h3>
          <div className="pair">
            <label>Site<select value={form.siteId || own[0].id} onChange={(e) => setForm({ ...form, siteId: e.target.value })}>{own.map((s: Any) => <option key={s.id} value={s.id}>{shortUrl(s.url)}</option>)}</select></label>
            <label>Watch<select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>{Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          </div>
          <label>How often<select value={form.cadenceHours} onChange={(e) => setForm({ ...form, cadenceHours: e.target.value })}><option value="24">Daily</option><option value="168">Weekly</option></select></label>
          <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" disabled={a.busy}>Add monitor</button></div>
        </form>
      ) : null}
      {a.node}
    </Section>
  );
}

export function Providers() {
  const [r, reload] = useResource<Any>(`${B}/providers`);
  return (
    <Section id="seo-prov" title="Measurement providers">
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <Note>None of these is verified in this environment yet. Verifying each (account, access, quota and cost on the provider’s own pricing page) is an owner step; until then real sites show “Not measured”.</Note>
            <ul className="ws-rows ws-card">
              {d.providers.map((p: Any) => (
                <li key={p.key}><Row title={p.name} support={`${p.use} · ${p.adapter}${p.flag ? ` · ${p.flag} ${p.flagOn ? 'on' : 'off'}` : ''}${p.credentials.length ? ` · ${p.credentials.map((c: Any) => `${c.name} ${c.present ? 'set' : 'not set'}`).join(', ')}` : ''}`} end={<span className="ws-badge">Not verified</span>} /></li>
              ))}
            </ul>
          </>
        )}
      </View>
    </Section>
  );
}
