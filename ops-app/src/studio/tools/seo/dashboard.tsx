import { useState } from 'react';
import { View, post, useAction, useResource } from '../../../lib';
import { Bar, Row } from '../../parts';
import { B, Note, Section, Sev, shortUrl, when, type Any } from './common';
import { Providers } from './overview';

// The global SEO dashboard (below the shared department activity): issues
// across clients from real audits, attention rows, filters and per-client
// SEO progress. Every number is counted on the server.

const SEVS = [['', 'All'], ['critical', 'Critical'], ['high', 'High'], ['medium', 'Medium'], ['low', 'Low']] as const;

export function SeoDashboard() {
  const [clientId, setClientId] = useState('');
  const [severity, setSeverity] = useState('');
  const qs = new URLSearchParams({ ...(clientId ? { clientId } : {}), ...(severity ? { severity } : {}) }).toString();
  const [r, reload] = useResource<Any>(`${B}/dashboard${qs ? `?${qs}` : ''}`);
  const a = useAction();
  return (
    <div className="seo" aria-label="SEO Studio tools">
      <View r={r} retry={reload} loading="Loading SEO results">
        {(d) => {
          const t = d.totals;
          const all = t.open + t.delegated + t.resolved;
          const parts = [['open', 'Open', t.open], ['delegated', 'Delegated', t.delegated], ['resolved', 'Resolved (verified by re-audit)', t.resolved]] as const;
          return (
            <>
              <Section id="seo-act" title="Search results work">
                <p className="seo-lead">
                  {all || t.audits30 ? <>
                    <b>{t.open + t.delegated}</b> open {t.open + t.delegated === 1 ? 'issue' : 'issues'} from site audits, <b>{t.delegated}</b> delegated as tasks.{' '}
                    <b>{t.resolved}</b> {t.resolved === 1 ? 'issue' : 'issues'} resolved, {t.resolved30} in the last 30 days.{' '}
                    {t.audits30} completed {t.audits30 === 1 ? 'audit' : 'audits'} across {t.auditedClients30} {t.auditedClients30 === 1 ? 'client' : 'clients'} in 30 days.{' '}
                    {t.monitorsActive ? `${t.monitorsActive} monitor${t.monitorsActive === 1 ? '' : 's'} active, ${t.monitorsDue} due now.` : 'No monitors set up.'}{severity ? ` Issue counts: ${severity} severity only.` : ''}
                  </> : 'No site audits yet. Add a client’s website on its SEO page and run an audit.'}
                </p>
                {all ? (
                  <>
                    <div className="ws-seg" role="img" aria-label={parts.map(([, l, n]) => `${l}: ${n}`).join(', ')}>
                      {parts.map(([k, , n]) => (n ? <span key={k} className={`seo-seg-i ${k}`} style={{ width: `${(n / all) * 100}%` }} /> : null))}
                    </div>
                    <ul className="ws-legend">{parts.map(([k, l, n]) => <li key={k}><i className={`seo-seg-i ${k}`} />{l} {n}</li>)}</ul>
                  </>
                ) : null}
                {d.canRunMonitors && t.monitorsDue ? (
                  <div className="ws-actions">
                    <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(() => post<Any>(`${B}/monitors/run-due`, {}), (x) => `Ran ${x.ran} monitor(s).`).then(reload)}>Run due monitors</button>
                  </div>
                ) : null}
                {a.node}
              </Section>

              <div className="ws-tabs" role="group" aria-label="Filter by severity">
                {SEVS.map(([k, l]) => <button key={k} type="button" aria-pressed={severity === k} onClick={() => setSeverity(k)}>{l}</button>)}
              </div>
              {d.filters.clients.length > 1 ? (
                <label className="ws-field">Client
                  <select value={clientId} onChange={(e) => setClientId(e.target.value)}><option value="">All clients</option>{d.filters.clients.map((c: Any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                </label>
              ) : null}

              <div className="seo-grid two">
                <Section id="seo-att" title="SEO attention">
                  {d.attention.length ? (
                    <ul className="ws-rows ws-card">
                      {d.attention.map((x: Any) => <li key={x.id}><Row title={x.title} support={`${x.clientName} · ${x.kind.replace(/_/g, ' ')} · ${when(x.createdAt)}`} end={<Sev s={x.severity} />} href={`/app/studio/project/${x.projectId}/seo`} /></li>)}
                    </ul>
                  ) : <Note>No open regressions or monitor problems{severity ? ' at this severity' : ''}.</Note>}
                </Section>
                <Section id="seo-clients" title="Client SEO progress">
                  {d.clients.length ? (
                    <ul className="ws-rows ws-card">
                      {d.clients.map((c: Any) => (
                        <li key={c.projectId}>
                          <a className="ws-row" href={`/app/studio/project/${c.projectId}/seo`} style={{ display: 'block' }}>
                            <span className="ws-row-title">{c.clientName}</span>
                            <span className="ws-row-support">
                              {c.score ? `Technical score ${c.score.value}${c.score.previous != null ? ` (was ${c.score.previous})` : ''}` : 'No completed audit'} · {c.open} open · {c.resolved} resolved · {c.monitors.active} monitor(s){c.monitors.notAllowed ? `, ${c.monitors.notAllowed} cannot run` : ''}
                            </span>
                            {c.score ? <Bar percent={c.score.value} label={`${c.clientName} technical score`} /> : null}
                          </a>
                        </li>
                      ))}
                    </ul>
                  ) : <Note>No client has SEO audits, issues or monitors yet.</Note>}
                </Section>
              </div>

              <Section id="seo-recent" title="Recent audits">
                {d.recent.length ? (
                  <ul className="ws-rows">
                    {d.recent.map((x: Any) => <li key={x.id}><Row title={`${x.clientName} · ${shortUrl(x.url)}`} support={`${x.status === 'completed' ? `Score ${x.score}` : x.status === 'not_measured' ? 'Not measured' : 'Failed'} · ${x.trigger === 'monitor' ? 'Monitor' : 'Manual'} · ${when(x.createdAt)}`} href={`/app/studio/project/${x.projectId}/seo`} /></li>)}
                  </ul>
                ) : <Note>No audits yet.</Note>}
              </Section>
              <Providers />
            </>
          );
        }}
      </View>
    </div>
  );
}
