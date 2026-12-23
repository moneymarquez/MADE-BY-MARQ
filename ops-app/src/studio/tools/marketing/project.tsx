import { useState } from 'react';
import { post, useAction, useResource, View } from '../../../lib';
import { Row } from '../../parts';
import { CampaignsTab } from './campaigns';
import { ContentTab } from './content';
import { CreativesTab } from './creatives';
import { PerformanceTab } from './performance';
import { StrategyTab } from './strategy';
import { badgeClass, type Any } from './util';

// One client project's Marketing workspace (master brief §7): Overview,
// Strategy, Campaigns, Creatives, Content, Performance.

const TABS = [['overview', 'Overview'], ['strategy', 'Strategy'], ['campaigns', 'Campaigns'], ['creatives', 'Creatives'], ['content', 'Content'], ['performance', 'Performance']] as const;
type Tab = (typeof TABS)[number][0];

export function ProjectMarketing({ projectId }: { projectId: string }) {
  const initial = (typeof window !== 'undefined' ? window.location.hash.replace('#marketing-', '') : '') as Tab;
  const [tab, setTab] = useState<Tab>(TABS.some(([k]) => k === initial) ? initial : 'overview');
  const [r, reload] = useResource<Any>(`/api/studio-tools/marketing/projects/${projectId}`);
  const pick = (k: Tab) => { setTab(k); window.history.replaceState(window.history.state, '', `#marketing-${k}`); };
  return (
    <section className="ws-section mk" aria-labelledby="mk-title">
      <h2 id="mk-title">Marketing workspace</h2>
      <div className="ws-tabs" role="group" aria-label="Marketing workspace sections">
        {TABS.map(([k, l]) => <button key={k} type="button" aria-pressed={tab === k} onClick={() => pick(k)}>{l}</button>)}
      </div>
      <div style={{ marginTop: 16 }}>
        <View r={r} retry={reload} loading="Loading the marketing workspace">
          {(d) => tab === 'overview' ? <Overview d={d} reload={reload} go={pick} />
            : tab === 'strategy' ? <StrategyTab d={d} reload={reload} />
              : tab === 'campaigns' ? <CampaignsTab d={d} reload={reload} />
                : tab === 'creatives' ? <CreativesTab d={d} reload={reload} />
                  : tab === 'content' ? <ContentTab projectId={projectId} campaigns={d.campaigns} canApprove={d.can.decide} />
                    : <PerformanceTab projectId={projectId} />}
        </View>
      </div>
    </section>
  );
}

function Overview({ d, reload, go }: { d: Any; reload: () => void; go: (t: Tab) => void }) {
  const a = useAction();
  const s = d.summary;
  const st = d.strategy.approved;
  return (
    <>
      <p style={{ margin: 0, fontSize: 16, lineHeight: '24px' }}>
        {st ? <>Strategy version <b>{st.version}</b> is approved. </> : <>No approved strategy yet. </>}
        {s.campaigns ? <><b>{s.campaigns}</b> {s.campaigns === 1 ? 'campaign' : 'campaigns'}: {s.awaitingOwner} waiting for the owner, {s.authorized} approved but not launched, none launched. </> : 'No campaigns yet. '}
        {s.creativesInReview || s.creativesApproved ? <><b>{s.creativesApproved}</b> approved {s.creativesApproved === 1 ? 'creative' : 'creatives'}, {s.creativesInReview} in review.</> : 'No creatives yet.'}
      </p>
      <p className="ws-note">Nothing launches, spends or publishes from Marketing Studio. Ad accounts and tracking are not connected (OT-ADS-01).</p>

      <div className="ws-cols ws-section">
        <section aria-labelledby="mk-funnel">
          <h3 id="mk-funnel" className="ws-h2">Funnel: ad → landing → inquiry → CRM → sale</h3>
          <ol className="mk-funnel ws-card">
            {d.funnel.map((f: Any) => (
              <li key={f.key} className={f.measured ? 'measured' : undefined}>
                <span className="t">{f.title} <span className={f.measured ? 'ws-badge ok' : f.configured ? 'ws-badge info' : 'ws-badge'}>{f.measured ? 'Measured' : f.configured ? 'Configured' : 'Not configured'}</span></span>
                <span className="r">{f.state}. {f.reason}</span>
              </li>
            ))}
          </ol>
        </section>
        <section aria-labelledby="mk-att">
          <h3 id="mk-att" className="ws-h2">Needs attention</h3>
          {d.attention.length ? (
            <ul className="ws-rows ws-card">
              {d.attention.map((x: Any) => <li key={x.id}><Row title={x.title} support={x.detail} end={d.can.decide ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void a.run(() => post(`/api/studio-tools/marketing/attention/${x.id}/dismiss`, {}), 'Dismissed.').then(reload)}>Dismiss<span className="visually-hidden"> — {x.title}</span></button> : null} /></li>)}
            </ul>
          ) : <p className="ws-note" style={{ marginTop: 0 }}>Nothing needs attention. The monitor checks recorded spend and inquiries against the strategy’s target cost per lead.</p>}
          <h3 className="ws-h2" style={{ marginTop: 24 }}>Proposed tests</h3>
          {d.tests.length ? (
            <ul className="ws-rows ws-card">
              {d.tests.map((t: Any) => (
                <li key={t.id}>
                  <Row title={t.hypothesis} support={`${t.change} Success: ${t.successMetric}. ${t.proposedBy === 'monitor' ? 'Proposed by the monitor.' : ''}`}
                    end={t.status === 'draft' && d.can.decide ? (
                      <span className="ws-actions" style={{ marginTop: 0 }}>
                        <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void a.run(() => post(`/api/studio-tools/marketing/tests/${t.id}/decide`, { accept: true }), 'Accepted. Nothing runs by itself: prepare the creative and request approval.').then(reload)}>Accept<span className="visually-hidden"> — {t.hypothesis}</span></button>
                        <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void a.run(() => post(`/api/studio-tools/marketing/tests/${t.id}/decide`, { accept: false }), 'Discarded.').then(reload)}>Discard<span className="visually-hidden"> — {t.hypothesis}</span></button>
                      </span>
                    ) : <span className={badgeClass(t.status === 'accepted' ? 'approved' : 'draft')}>{t.status === 'accepted' ? 'Accepted' : 'Draft'}</span>} />
                </li>
              ))}
            </ul>
          ) : <p className="ws-note" style={{ marginTop: 0 }}>No tests proposed.</p>}
        </section>
      </div>
      {a.node}
      <div className="ws-actions">
        <button type="button" className="secondary" onClick={() => go('strategy')}>Open strategy</button>
        <button type="button" className="secondary" onClick={() => go('campaigns')}>Open campaigns</button>
      </div>
    </>
  );
}
