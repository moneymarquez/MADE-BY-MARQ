import { lazy, Suspense } from 'react';
import './outreach.css';
import { Loading, View, useResource } from '../lib';
import { OIcon } from './icons';
import { GoalBar, GroupList, GroupRow } from './ui';
import { ChannelDashboard, CHANNEL_META } from './channels';
import { CallingWorkspace } from './workspace';
import { LeadPool } from './pool';
import { ApprovePage, CallQueuePage, FollowUpsPage, OutreachAnalytics, PitchLibrary } from './pages';
import { DialingProvider, useDialing } from './perm';
import { AutonomyPage } from '../growth/autonomy';
import { LeadGenStatus } from '../growth/channel';

// Outreach (master brief §4–§5): the home with the daily call goal and the
// two grouped lists, the six channel dashboards, Find leads with the map,
// the Lead Pool, the call queue and the calling workspace. Pipeline, Lead
// inbox, Companies and client records stay where they were (ops.tsx).

/* eslint-disable @typescript-eslint/no-explicit-any */
const loadFind = () => import('./find');
const FindLeadsPage = lazy(loadFind);
// Fetch the map page's code in the background once the app is idle, so the
// first tap on Find leads does not wait for it.
if (typeof window !== 'undefined') window.setTimeout(() => { void loadFind().catch(() => undefined); }, 2500);

const OWN = new Set(['find', 'pool', 'calls', 'approve', 'call', 'follow-ups', 'analytics', 'scoreboard', 'pitches', 'channel', 'autonomy']);
/** Routes this module renders; everything else under /app/outreach stays with the CRM screens. */
export const isOutreachRoute = (rest: string[]) => rest.length === 0 || rest[0] === '' || OWN.has(rest[0]);

export function OutreachSection({ rest, role }: { rest: string[]; role: string }) {
  return <DialingProvider role={role}><OutreachPage rest={rest} role={role} /></DialingProvider>;
}

function OutreachPage({ rest, role }: { rest: string[]; role: string }) {
  const [a, b, c] = rest;
  if (!a) return <OutreachHome senior={role === 'owner' || role === 'manager'} />;
  if (a === 'autonomy') return role === 'owner' || role === 'manager' ? <AutonomyPage owner={role === 'owner'} /> : <p className="note warn">Autonomy is for the owner and managers. <a href="/app/outreach">Back to Outreach</a></p>;
  if (a === 'channel' && b && b in CHANNEL_META) return <ChannelDashboard key={b} channel={b} role={role} view={c} />;
  if (a === 'find') return <Suspense fallback={<Loading label="Loading Find leads" />}><FindLeadsPage /></Suspense>;
  if (a === 'pool') return <LeadPool />;
  if (a === 'calls') return <CallQueuePage />;
  if (a === 'approve') return <ApprovePage />;
  if (a === 'call' && b === 'lead' && c) return <CallingWorkspace key={`lead:${c}`} single={c} />;
  if (a === 'call' && b) return <CallingWorkspace key={b} sessionId={b} />;
  if (a === 'follow-ups') return <FollowUpsPage role={role} />;
  if (a === 'analytics' || a === 'scoreboard') return <OutreachAnalytics role={role} />;
  if (a === 'pitches') return <PitchLibrary />;
  return <p className="note warn">That Outreach page does not exist. <a href="/app/outreach">Back to Outreach</a></p>;
}

const n = (v: number | null | undefined, unit: string) => (v ? `${v.toLocaleString()} ${unit}` : null);

function OutreachHome({ senior }: { senior: boolean }) {
  const [r, reload] = useResource<any>('/api/lie/outreach');
  const dial = useDialing();
  return (
    <div className="or">
      <p className="or-sub">Every conversation is an opportunity</p>
      <View r={r} retry={reload} loading="Loading Outreach">
        {(d) => (
          <div className="or-home">
            <section className="or-card or-goal-card" aria-label="Today">
              <GoalBar goal={d.goal} />
              <a className="button or-black" href={d.session ? `/app/outreach/call/${d.session.id}` : '/app/outreach/calls'}>
                <OIcon name="phone" size={18} /> {d.session ? `Continue calling (prospect ${d.session.position} of ${d.session.total})` : 'Continue calling'}
              </a>
            </section>
            <div className="or-home-cols">
              <GroupList title="Lead workspace" id="or-ws">
                <GroupRow href="/app/outreach/find" icon="search" title="Find leads" sub={dial.can('create_lead_searches') ? 'Map, territories and the Lead Pool' : 'Map and coverage. Ask the owner to switch on Create lead searches to search.'} badge={n(d.workspace.active_searches, 'running')} />
                <GroupRow href="/app/outreach/calls" icon="phone" title="Call queue" sub="Ready-to-call prospects, in order" badge={d.workspace.queue ? `${d.workspace.queue}${d.workspace.queue_capped ? '+' : ''} ready` : null} />
                <GroupRow href="/app/outreach/follow-ups" icon="clock" title="Follow-ups" sub="Callbacks and interested prospects" badge={n(d.workspace.follow_ups_due, 'due')} />
                <GroupRow href="/app/outreach/analytics" icon="bars" title="Analytics" sub="Calls, conversations, meetings and wins" />
                <GroupRow href="/app/outreach/pitches" icon="folder" title="Pitches" sub="Openers, scripts and objections" badge={n(d.workspace.pitches, d.workspace.pitches === 1 ? 'script' : 'scripts')} />
              </GroupList>
              <GroupList title="Lead generation channels" id="or-ch">
                {senior ? <LeadGenStatus /> : null}
                {Object.entries(CHANNEL_META).map(([k, m]) => {
                  const ch = d.channels[k];
                  return <GroupRow key={k} href={`/app/outreach/channel/${k}`} icon={m.icon} title={m.title} sub={m.sub} badge={ch?.count ? `${ch.count.toLocaleString()} ${ch.unit}` : null} />;
                })}
              </GroupList>
            </div>
          </div>
        )}
      </View>
    </div>
  );
}
