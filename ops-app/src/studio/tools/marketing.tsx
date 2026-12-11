import { useState } from 'react';
import { post, useAction, useResource, View } from '../../lib';
import { Row } from '../parts';
import type { ToolProps } from './shared';
import { dateTime } from './marketing/api';
import { ProjectMarketing } from './marketing/project';
import { CHANNELS, PLATFORM_LABEL, STATUS_LABEL, badgeClass, cap, usd, type Any } from './marketing/util';

// Marketing Studio (master brief §7; run 2 WS-F). On a client's Marketing
// page (projectId set): the campaign workspace. On the global Marketing
// dashboard: campaigns, attention, creatives and planned posts across
// clients, with filters. Real rows only; nothing launches or publishes.
export function MarketingTools({ projectId }: ToolProps) {
  return projectId ? <ProjectMarketing projectId={projectId} /> : <GlobalMarketing />;
}

function GlobalMarketing() {
  const [f, setF] = useState({ clientId: '', platform: '', status: '' });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const [r, reload] = useResource<Any>(`/api/studio-tools/marketing/overview${qs ? `?${qs}` : ''}`);
  const a = useAction();
  return (
    <section className="ws-section mk" aria-labelledby="mk-global">
      <h2 id="mk-global">Campaigns and creatives</h2>
      <View r={r} retry={reload} loading="Loading campaigns">
        {(d) => (
          <>
            <p style={{ margin: 0, fontSize: 16, lineHeight: '24px' }}>
              {d.totals.campaigns ? <><b>{d.totals.campaigns}</b> {d.totals.campaigns === 1 ? 'campaign' : 'campaigns'}: {d.totals.awaitingOwner} waiting for the owner, {d.totals.authorized} approved but not launched, none launched. {d.totals.inReview} {d.totals.inReview === 1 ? 'creative' : 'creatives'} in review.</> : 'No campaigns yet.'}
            </p>
            <p className="ws-note">No ad account is connected (OT-ADS-01), so nothing launches and no platform results exist. Campaigns are planned and authorized here.</p>
            <div className="mk-filters ws-section">
              <label className="ws-field">Client
                <select value={f.clientId} onChange={(e) => setF({ ...f, clientId: e.target.value })}><option value="">All clients</option>{d.filters.clients.map((c: Any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
              </label>
              <label className="ws-field">Platform
                <select value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })}><option value="">All platforms</option>{d.filters.platforms.map((p: string) => <option key={p} value={p}>{PLATFORM_LABEL[p]}</option>)}</select>
              </label>
              <label className="ws-field">Status
                <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">All statuses</option>{d.filters.statuses.map((s: string) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select>
              </label>
            </div>
            <div className="ws-cols">
              <section aria-labelledby="mk-g-c">
                <h3 id="mk-g-c" className="ws-h2">Campaigns</h3>
                {d.campaigns.length ? (
                  <ul className="ws-rows ws-card">
                    {d.campaigns.map((c: Any) => (
                      <li key={c.id}><Row href={`/app/studio/project/${c.projectId}/marketing#marketing-campaigns`} title={c.name}
                        support={`${c.clientName} · ${PLATFORM_LABEL[c.platform]} · ${c.platform === 'organic' ? 'No paid budget' : c.budgetMinor == null ? 'No budget' : `${cap(c.budgetType)} ${usd(c.budgetMinor)}`} · ready ${c.ready} of ${c.readyOf}`}
                        end={<span className={badgeClass(c.status)}>{STATUS_LABEL[c.status]}</span>} /></li>
                    ))}
                  </ul>
                ) : <p className="ws-note" style={{ marginTop: 0 }}>{qs ? 'No campaigns match these filters.' : 'No campaigns yet. Create one from a client’s Marketing page.'}</p>}
                <h3 className="ws-h2" style={{ marginTop: 24 }}>Needs attention</h3>
                {d.attention.length ? (
                  <ul className="ws-rows ws-card">{d.attention.map((x: Any) => <li key={x.id}><Row href={`/app/studio/project/${x.projectId}/marketing#marketing-overview`} title={x.title} support={`${x.clientName} · ${x.detail}`} /></li>)}</ul>
                ) : <p className="ws-note" style={{ marginTop: 0 }}>Nothing needs attention.</p>}
                {d.canRunMonitor ? (
                  <div className="ws-actions">
                    <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void a.run(() => post('/api/studio-tools/marketing/monitor/run', {}), (x: Any) => `Checked ${x.projects} ${x.projects === 1 ? 'project' : 'projects'} over the last 30 days: ${x.created} new ${x.created === 1 ? 'item' : 'items'}, ${x.tests} draft ${x.tests === 1 ? 'test' : 'tests'}.`).then(reload)}>Check performance now</button>
                  </div>
                ) : null}
                {a.node}
              </section>
              <section aria-labelledby="mk-g-k">
                <h3 id="mk-g-k" className="ws-h2">Creatives</h3>
                {d.creatives.length ? (
                  <ul className="ws-rows ws-card">
                    {d.creatives.map((k: Any) => (
                      <li key={k.id}><Row href={`/app/studio/project/${k.projectId}/marketing#marketing-creatives`} title={k.current.headline}
                        support={`${k.clientName} · ${k.title} · ${cap(k.format)} · version ${k.current.version}${k.current.previewUrl ? ' · preview linked' : ''}`}
                        end={<span className={badgeClass(k.current.status)}>{k.current.status === 'in_review' ? 'In review' : cap(k.current.status)}</span>} /></li>
                    ))}
                  </ul>
                ) : <p className="ws-note" style={{ marginTop: 0 }}>No creatives yet.</p>}
                <h3 className="ws-h2" style={{ marginTop: 24 }}>Planned posts, next 14 days</h3>
                {d.upcoming.length ? (
                  <ul className="ws-rows ws-card">
                    {d.upcoming.map((p: Any) => <li key={p.id}><Row href={`/app/studio/project/${p.projectId}/marketing#marketing-content`} title={`${dateTime(p.scheduledFor)} · ${CHANNELS[p.channel]}`} support={`${p.clientName} · ${p.caption}`} end={<span className={badgeClass(p.status)}>{p.status === 'approved' ? 'Approved' : 'Draft'}</span>} /></li>)}
                  </ul>
                ) : <p className="ws-note" style={{ marginTop: 0 }}>No posts planned in the next 14 days.</p>}
              </section>
            </div>
          </>
        )}
      </View>
    </section>
  );
}
