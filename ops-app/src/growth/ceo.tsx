import { useState, type FormEvent } from 'react';
import { ApiError, money, post, useResource } from '../lib';
import { HIcon } from '../ui/home-icons';
import { ago } from '../ui/dashboard';
import './growth.css';

// The CEO home (growth brief §1), drawn inside the approved Overview with
// the same cards and rows: Ask Chief of Staff, Today, Needs you (decisions
// only, recommendation first), Handled by agents (a digest, failures
// apart) and the six departments. Everything comes from
// GET /api/growth/overview; nothing here is simulated.

/* eslint-disable @typescript-eslint/no-explicit-any */
export const CHANNEL_TITLE: Record<string, string> = {
  business_prospecting: 'Business prospecting', paid_advertising: 'Paid advertising', website_inquiries: 'Website inquiries',
  recruitment: 'Recruitment', referrals: 'Referrals', organic_marketing: 'Organic marketing',
};
const URGENT: Record<string, string> = { critical: 'Critical', high: 'High', normal: 'Normal', low: 'Low' };

export function CeoPanel() {
  const [r, reload] = useResource<any>('/api/growth/overview');
  if (r.state === 'loading') return <div className="mbm-ceo" aria-busy="true"><div className="mbm-card mbm-skel mbm-skel-list" /></div>;
  if (r.state === 'error') {
    // An organization whose growth tables are not migrated yet keeps the approved dashboard; the panel says why.
    return (
      <div className="mbm-ceo">
        <div className="mbm-card ge-note" role="status">
          <p><strong>Growth work couldn’t load.</strong> {r.failure.message}</p>
          <button type="button" className="mbm-btn" onClick={reload}>Try again</button>
        </div>
      </div>
    );
  }
  const d = r.data;
  const needs = (d.needsYou as any[]).filter((x) => x.kind !== 'approval');
  const otherApprovals = (d.needsYou as any[]).length - needs.length;
  return (
    <div className="mbm-ceo">
      {d.paused ? <p className="ge-banner" role="status"><HIcon name="alert" size={18} /> Growth work is paused{d.pausedReason ? `: ${d.pausedReason}` : ''}. Nothing new starts and nothing approved is sent. <a href="/app/outreach/autonomy">Autonomy</a></p> : null}
      <AskChief onDone={reload} />

      <section className="mbm-section" aria-labelledby="ge-today-h">
        <h2 id="ge-today-h" className="mbm-h-sm">Today</h2>
        <ul className="ge-today">
          {(d.today as any[]).filter((t) => t.key !== 'revenue').map((t) => {
            const value = 'valueMinor' in t ? (t.valueMinor == null ? '—' : money(t.valueMinor)) : t.value;
            const body = (
              <>
                <span className="ge-t-label">{t.label}</span>
                <span className={`ge-t-value${t.key === 'critical' && t.value ? ' bad' : ''}`}>{value}{t.capMinor ? <span className="mbm-muted"> of {money(t.capMinor)}</span> : null}</span>
                {t.detail || t.note ? <span className="ge-t-note">{t.detail ?? t.note}</span> : null}
              </>
            );
            return <li key={t.key} className="mbm-card">{t.href ? <a href={t.href}>{body}</a> : <div>{body}</div>}</li>;
          })}
        </ul>
        <p className="ge-fresh mbm-muted">{d.freshness ? `Agents last finished work ${ago(d.freshness).toLowerCase()}.` : 'No agent work has run yet.'}{d.mode !== 'live' ? ' Test mode: nothing reaches a real person.' : ''}</p>
      </section>

      <div className="ge-cols">
        <div>
        <section className="mbm-section" aria-labelledby="ge-needs-h">
          <h2 id="ge-needs-h">Needs you</h2>
          <ul className="mbm-card mbm-list ge-needs">
            {needs.length ? needs.map((x) => (
              <li key={x.key} className="mbm-row">
                <a href={x.href}>
                  {x.urgency === 'critical' || x.urgency === 'high' ? <span className={`ge-urg ${x.urgency}`}>{URGENT[x.urgency]}</span> : <span className="mbm-row-icon"><HIcon name={x.kind === 'owner_task' ? 'alert' : 'checkCircle'} size={24} /></span>}
                  <span className="mbm-row-text">
                    <span className="mbm-row-title">{x.recommendation}</span>
                    <span className="mbm-row-sub">{x.title}{x.channel ? ` · ${CHANNEL_TITLE[x.channel] ?? x.channel}` : ''}</span>
                  </span>
                  <HIcon name="chevron" size={18} stroke={1.8} className="mbm-chev" />
                </a>
              </li>
            )) : (
              <li className="mbm-row mbm-empty"><div><span className="mbm-row-icon"><HIcon name="checkCircle" size={24} /></span><span className="mbm-row-text"><span className="mbm-row-title">No growth decisions waiting</span><span className="mbm-row-sub">Drafts that need you show here, most important first.</span></span></div></li>
            )}
          </ul>
          <p className="ge-more">
            {d.needsYouTotal > needs.length + otherApprovals ? <a href="/app/overview/decisions">See all {d.needsYouTotal}</a> : <a href="/app/overview/decisions">All decisions</a>}
            {otherApprovals ? <span className="mbm-muted"> · {otherApprovals} other approval{otherApprovals === 1 ? '' : 's'} under Needs your attention</span> : null}
          </p>
        </section>

        <section className="mbm-section" aria-labelledby="ge-dep-h">
          <h2 id="ge-dep-h" className="mbm-h-sm">Departments</h2>
          <ul className="mbm-card mbm-list mbm-compact ge-deps">
            {(d.departments as any[]).map((x) => (
              <li key={x.channel} className="mbm-row">
                <a href={x.href}>
                  <span className="mbm-row-text"><span className="mbm-row-title">{CHANNEL_TITLE[x.channel]}</span>
                    <span className="mbm-row-sub">{x.pending ? `${x.pending} waiting for you` : 'Nothing waiting'}{x.prepared7d ? ` · ${x.prepared7d} prepared this week` : ''}</span></span>
                  <span className={`mbm-status ${x.mode === 'Auto' ? 'ok' : x.mode === 'Prepare' ? 'warn' : 'idle'}`}><i aria-hidden="true" />{x.mode}</span>
                  <HIcon name="chevron" size={18} stroke={1.8} className="mbm-chev" />
                </a>
              </li>
            ))}
          </ul>
        </section>
        </div>

        <Handled h={d.handled} />
      </div>
    </div>
  );
}

function Handled({ h }: { h: any }) {
  const c = h.completed;
  const parts = [
    c.jobs && `${c.jobs} run${c.jobs === 1 ? '' : 's'} finished`, c.approvedInternally && `${c.approvedInternally} internal draft${c.approvedInternally === 1 ? '' : 's'} approved by review`,
    c.revisions && `${c.revisions} correction${c.revisions === 1 ? '' : 's'}`, c.stoppedByReview && `${c.stoppedByReview} stopped by review`, c.sentAndConfirmed && `${c.sentAndConfirmed} sent and confirmed`,
  ].filter(Boolean) as string[];
  const fails = h.failures.jobs + h.failures.blockedActions;
  return (
    <section className="mbm-section" aria-labelledby="ge-handled-h">
      <h2 id="ge-handled-h" className="mbm-h-sm">Handled by agents</h2>
      <div className="mbm-card ge-digest">
        <p>{parts.length ? `Last ${h.hours} hours: ${parts.join(' · ')}.` : `Nothing finished in the last ${h.hours} hours.`}</p>
        {fails ? <p className="ge-fail" role="status"><HIcon name="alert" size={16} /> {h.failures.jobs ? `${h.failures.jobs} run${h.failures.jobs === 1 ? '' : 's'} failed` : ''}{h.failures.jobs && h.failures.blockedActions ? ' · ' : ''}{h.failures.blockedActions ? `${h.failures.blockedActions} item${h.failures.blockedActions === 1 ? '' : 's'} could not go out` : ''}</p> : null}
        {h.recent.length ? (
          <ul className="ge-recent">
            {h.recent.slice(0, 4).map((j: any) => <li key={j.id}><span>{j.title}</span><span className="mbm-muted">{j.summary ?? j.state.replace(/_/g, ' ')} · {ago(j.at)}</span></li>)}
          </ul>
        ) : null}
      </div>
    </section>
  );
}

/** Typed commands, answered from real data. A command can start internal
 *  work or open a review; it never approves anything. */
export function AskChief({ onDone }: { onDone?: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true); setError(null);
    try {
      const a = await post<any>('/api/growth/command', { text });
      setAnswer(a);
      if (a.status === 'job_started' || a.status === 'paused') onDone?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.failure.message : 'Something went wrong.');
    } finally { setBusy(false); }
  };
  return (
    <section className="mbm-section ge-ask" aria-labelledby="ge-ask-h">
      <h2 id="ge-ask-h" className="mbm-h-sm">Ask Chief of Staff</h2>
      <form className="mbm-card ge-ask-form" onSubmit={submit}>
        <label className="mbm-visually-hidden" htmlFor="ge-ask-in">Ask a question or give an instruction</label>
        <input id="ge-ask-in" value={text} maxLength={1000} placeholder="What do I need to do today?" onChange={(e) => setText(e.target.value)} autoComplete="off" />
        <button type="submit" className="mbm-btn primary" disabled={busy || !text.trim()}>{busy ? 'Working…' : 'Ask'}</button>
      </form>
      <p className="ge-ask-hint mbm-muted">Answers come from your records. Approvals only happen on a decision card.</p>
      {error ? <p className="note err" role="alert">{error}</p> : null}
      {answer ? (
        <div className={`mbm-card ge-answer ${answer.status}`} role="status">
          {answer.lines.map((l: string, i: number) => <p key={i}>{l}</p>)}
          {answer.links.length ? <p className="ge-links">{answer.links.map((l: any) => <a key={l.href + l.label} href={l.href}>{l.label}</a>)}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
