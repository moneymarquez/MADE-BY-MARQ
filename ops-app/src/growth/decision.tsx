import { useState } from 'react';
import { View, day, navigate, post, useAction, useAsk, useResource, when } from '../lib';
import { CHANNEL_TITLE } from './ceo';
import './growth.css';

// A decision card (growth brief §1.3): recommendation first, then the exact
// items, their evidence and the independent reviews. Approve and reject go
// through the existing approvals queue (owner, fresh step-up, exact hash);
// an edit or a removal makes a new exact batch, so the old approval can
// never cover different text.

/* eslint-disable @typescript-eslint/no-explicit-any */
const FILTERS = [['awaiting', 'Awaiting you'], ['critical', 'Critical'], ['snoozed', 'Snoozed'], ['resolved', 'Resolved (7 days)']] as const;

export function DecisionsPage() {
  const initial = new URLSearchParams(window.location.search).get('filter');
  const [filter, setFilter] = useState<string>(FILTERS.some(([k]) => k === initial) ? initial! : 'awaiting');
  const [r, reload] = useResource<any[]>(`/api/growth/decisions?filter=${filter}`);
  return (
    <div className="ge">
      <div className="ge-seg" role="group" aria-label="Show">
        {FILTERS.map(([k, t]) => <button key={k} type="button" className={filter === k ? '' : 'secondary'} aria-pressed={filter === k} onClick={() => setFilter(k)}>{t}</button>)}
      </div>
      <View r={r} retry={reload} loading="Loading decisions">
        {(d) => d.length ? (
          <ul className="ge-list">
            {d.map((x) => (
              <li key={x.key} className="ge-item">
                <a href={x.href}>
                  <span className={`ge-urg ${x.urgency}`}>{x.urgency}</span>
                  <span className="ge-item-t">
                    <strong>{x.recommendation || x.title}</strong>
                    <span className="muted">{x.title}{x.channel ? ` · ${CHANNEL_TITLE[x.channel] ?? x.channel}` : ''} · {x.state}{x.snoozed_until ? ` · snoozed until ${when(x.snoozed_until)}` : ''}</span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        ) : <p className="muted">Nothing here.</p>}
      </View>
    </div>
  );
}

export function DecisionSheet({ decisionKey, owner }: { decisionKey: string; owner: boolean }) {
  const [r, reload] = useResource<any>(`/api/growth/decisions/${encodeURIComponent(decisionKey)}`);
  return (
    <div className="ge">
      <p><a href="/app/overview">← Back to Overview</a></p>
      <View r={r} retry={reload} loading="Loading the decision">
        {(d) => d.kind === 'batch' ? <BatchCard d={d} owner={owner} reload={reload} />
          : d.kind === 'artifact' ? <ArtifactCard a={d.artifact} reload={reload} />
            : <ReplyCard r={d.reply} />}
      </View>
    </div>
  );
}

function Snooze({ k }: { k: string }) {
  const a = useAction();
  return (
    <>
      <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(() => post(`/api/growth/decisions/${encodeURIComponent(k)}/snooze`, { hours: 24 }), (x: any) => x.snoozed ? 'Snoozed for 24 hours.' : { ok: false, text: x.reason ?? 'Not snoozed.' })}>Snooze 24 hours</button>
      {a.node}
    </>
  );
}

function BatchCard({ d, owner, reload }: { d: any; owner: boolean; reload: () => void }) {
  const a = useAction();
  const { ask, node } = useAsk();
  const open = d.status === 'pending';
  const decide = (approve: boolean, reason: string | null) => a.run(
    () => post<any>(`/api/approvals/${d.approval.id}/decide`, { approve, reason, subjectHash: d.approval.subject_hash }),
    (x) => x?.status === 'invalidated' ? { ok: false, text: `Not applied: ${x.reason}. Nothing was sent.` } : approve ? 'Approved. Each item is checked again right before it goes out.' : 'Rejected. The reason is kept on the trust record.',
  ).then(reload);
  const reject = async () => {
    const v = await ask({ title: 'Reject this batch', fields: [{ name: 'reason', label: 'Why (kept on the trust record)', type: 'textarea', required: true }], confirmLabel: 'Reject', danger: true });
    if (v) await decide(false, String(v.reason));
  };
  const edit = async (item: any) => {
    const v = await ask({ title: 'Edit this draft', body: <p>The edit becomes its own approval. The rest of the batch is re-made as it was.</p>, confirmLabel: 'Save edit',
      fields: [{ name: 'subject', label: 'Subject', initial: item.payload.subject ?? '' }, { name: 'body', label: 'Message', type: 'textarea', required: true, initial: item.payload.body ?? '' }] });
    if (!v) return;
    const body: Record<string, string> = { body: String(v.body) };
    if (item.payload.subject != null && String(v.subject)) body.subject = String(v.subject);
    await a.run(() => post(`/api/growth/actions/${item.id}/edit`, body), 'Saved. It is now its own decision under Needs you.');
    navigate('/app/overview');
  };
  const remove = async (item: any) => {
    const v = await ask({ title: 'Take this draft out', fields: [{ name: 'reason', label: 'Why', type: 'textarea', required: true }], confirmLabel: 'Take it out', danger: true });
    if (!v) return;
    await a.run(() => post(`/api/growth/actions/${item.id}/remove`, { reason: String(v.reason) }), 'Taken out. The rest were re-batched for approval.');
    navigate('/app/overview');
  };
  return (
    <article className="ge-card">
      <header>
        <p className="eyebrow">{CHANNEL_TITLE[d.channel] ?? d.channel}</p>
        <h2>{d.title}</h2>
        <p className="ge-rec"><strong>Recommendation:</strong> approve these {d.items.length} exact draft{d.items.length === 1 ? '' : 's'}. Each passed the evidence check and an independent review.</p>
        <dl className="ge-facts">
          <div><dt>Status</dt><dd>{open ? 'Waiting for you' : d.status}{d.reason ? ` · ${d.reason}` : ''}</dd></div>
          <div><dt>Cost</dt><dd>{d.cost}</dd></div>
          {d.policy ? <div><dt>Policy</dt><dd>{d.policy.title}: {d.policy.owner_always ? 'you approve every one' : `${d.policy.effective}${d.policy.reason ? ` (${d.policy.reason})` : ''}`} · {d.policy.streak} unchanged approval{d.policy.streak === 1 ? '' : 's'} in a row</dd></div> : null}
          <div><dt>Requested</dt><dd>{when(d.requested_at)}</dd></div>
        </dl>
      </header>
      {open ? (
        <div className="row wrap ge-actions">
          {owner ? <button type="button" disabled={a.busy} onClick={() => void decide(true, null)}>Approve all {d.items.length}</button> : <p className="muted">Only the owner approves. You can take a draft out or snooze it.</p>}
          {owner ? <button type="button" className="secondary" disabled={a.busy} onClick={() => void reject()}>Reject…</button> : null}
          <Snooze k={d.key} />
        </div>
      ) : null}
      {a.node}
      <ol className="ge-items">
        {d.items.map((it: any) => (
          <li key={it.id} className="ge-draft">
            <div className="ge-draft-head">
              <strong>{it.recipient.business ?? it.recipient.name ?? 'Recipient'}</strong>
              <span className="muted">{it.recipient.email ? `To ${it.recipient.email}` : it.kind.replace(/_/g, ' ')}{it.synthetic ? ' · sandbox' : ''} · v{it.version}{it.revisions ? ` · ${it.revisions} correction${it.revisions === 1 ? '' : 's'}` : ''}</span>
            </div>
            {it.payload.subject ? <p className="ge-subject">{it.payload.subject}</p> : null}
            {it.payload.body ? <pre className="ge-body">{it.payload.body}</pre> : <pre className="ge-body">{JSON.stringify(it.payload, null, 2)}</pre>}
            {it.payload.footer ? <p className="ge-footer muted">{[it.payload.footer.business, it.payload.footer.address].filter(Boolean).join(' · ')}{it.payload.footer.opt_out ? ` · ${it.payload.footer.opt_out}` : ''}</p> : null}
            {it.evidence?.length ? (
              <details><summary>Evidence ({it.evidence.length})</summary>
                <ul>{it.evidence.map((e: any) => <li key={e.id}>{e.observed}{e.url ? <> · <a href={e.url} target="_blank" rel="noreferrer noopener">source</a></> : null} · checked {day(e.checked_at)}</li>)}</ul>
              </details>
            ) : null}
            <details><summary>Reviews ({it.reviews.length})</summary>
              <ul>{it.reviews.map((rv: any, i: number) => <li key={i}>{rv.role} ({rv.identity}{rv.shadow ? ', shadow' : ''}) on v{rv.version}: <strong>{rv.verdict}</strong>{rv.reasons?.length ? ` · ${rv.reasons.join(', ')}` : ''} · {rv.rationale}</li>)}</ul>
            </details>
            {open && it.state === 'pending_approval' ? (
              <div className="row wrap">
                {owner && it.payload.body ? <button type="button" className="secondary" disabled={a.busy} onClick={() => void edit(it)}>Edit</button> : null}
                <button type="button" className="secondary" disabled={a.busy} onClick={() => void remove(it)}>Take out</button>
              </div>
            ) : <p className="muted small">{it.state.replace(/_/g, ' ')}{it.blocked_reason ? `: ${it.blocked_reason}` : ''}</p>}
          </li>
        ))}
      </ol>
      {node}
    </article>
  );
}

function ArtifactCard({ a: art, reload }: { a: any; reload: () => void }) {
  const act = useAction();
  const open = ['escalated', 'held', 'blocked'].includes(art.status);
  const resolve = (decision: 'dismiss' | 'retry') => act.run(() => post<any>(`/api/growth/artifacts/${art.id}/resolve`, { decision }),
    (x) => decision === 'retry' ? (x.job?.state === 'paused' ? { ok: false, text: `Not restarted: ${x.job.blocker}` } : 'Sent back for one more pass. The new draft is reviewed again.') : 'Dismissed.').then(reload);
  return (
    <article className="ge-card">
      <header>
        <p className="eyebrow">{CHANNEL_TITLE[art.channel] ?? art.channel}</p>
        <h2>Check a {art.kind.replace(/_/g, ' ')}{art.content?.business ? ` for ${art.content.business}` : ''}</h2>
        <p className="ge-rec"><strong>Why it is here:</strong> {art.validation?.why ?? 'The reviewers could not settle it.'}</p>
        <dl className="ge-facts"><div><dt>Status</dt><dd>{art.status}</dd></div><div><dt>Version</dt><dd>v{art.version} · {art.revisions} correction{art.revisions === 1 ? '' : 's'}</dd></div></dl>
      </header>
      {open ? <div className="row wrap ge-actions">
        <button type="button" disabled={act.busy} onClick={() => void resolve('retry')}>Send back for one more pass</button>
        <button type="button" className="secondary" disabled={act.busy} onClick={() => void resolve('dismiss')}>Dismiss</button>
        <Snooze k={`artifact:${art.id}`} />
      </div> : null}
      {act.node}
      <pre className="ge-body">{JSON.stringify(art.content, null, 2)}</pre>
      <details open><summary>Reviews ({art.reviews.length})</summary>
        <ul>{art.reviews.map((rv: any, i: number) => <li key={i}>{rv.role} ({rv.identity}{rv.shadow ? ', shadow' : ''}) on v{rv.version}: <strong>{rv.verdict}</strong>{rv.reasons?.length ? ` · ${rv.reasons.join(', ')}` : ''} · {rv.rationale}</li>)}</ul>
      </details>
    </article>
  );
}

function ReplyCard({ r }: { r: any }) {
  const a = useAction();
  const [done, setDone] = useState(!!r.handled_at);
  return (
    <article className="ge-card">
      <header>
        <p className="eyebrow">Business prospecting</p>
        <h2>{r.business ?? 'A prospect'} replied</h2>
        <p className="ge-rec"><strong>Recommendation:</strong> {r.classification === 'positive' ? 'call them, or offer two times.' : 'read it and answer yourself.'}</p>
        <dl className="ge-facts"><div><dt>Sorted as</dt><dd>{r.classification}</dd></div><div><dt>Received</dt><dd>{when(r.received_at)}</dd></div>{r.phone ? <div><dt>Phone</dt><dd><a href={`tel:${r.phone}`}>{r.phone}</a></dd></div> : null}</dl>
      </header>
      <blockquote className="ge-quote">{r.excerpt}</blockquote>
      <div className="row wrap ge-actions">
        {done ? <p className="note ok">Marked handled.</p> : <button type="button" disabled={a.busy} onClick={() => void a.run(() => post(`/api/growth/replies/${r.id}/handled`, {}), 'Marked handled.').then((x) => { if (x) setDone(true); })}>Mark handled</button>}
        <Snooze k={`reply:${r.id}`} />
      </div>
      {a.node}
    </article>
  );
}
