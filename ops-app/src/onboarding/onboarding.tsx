import { useState, type FormEvent } from 'react';
import { Dialog, Empty, View, navigate, post, useAction, useResource } from '../lib';
import { Bar, Mark, Row, shortDate } from '../studio/parts';
import { PlanTools, TailoredQuestionnaire } from './generated';
import { PhoneEntry } from './phone-entry';

// Onboarding (master brief §6, W2). Every profile shows the exact seven
// stages, each derived on the server from records (checkmark = done, gold
// "Next", gray = pending). Nothing here sends a message, takes a payment or
// activates work by itself: activation is the owner's explicit start and the
// server enforces its gate.

type Stage = { key: string; label: string; support: string; state: 'done' | 'next' | 'pending' };

export function OnboardingSection({ rest }: { rest: string[] }) {
  if (rest[0] && /^[0-9a-f-]{36}$/i.test(rest[0])) return <ProfilePage id={rest[0]} />;
  return <ProfileList />;
}

function ProfileList() {
  const [r, reload] = useResource<any>('/api/onboarding/profiles');
  const [creating, setCreating] = useState(false);
  return (
    <div className="ws">
      <View r={r} retry={reload} loading="Loading profiles">
        {(d) => (
          <>
            <div className="ws-head-row">
              <p className="ws-sub" style={{ margin: 0 }}>Every prospect from the first conversation to an activated project.</p>
              {d.canCreate ? <button type="button" onClick={() => setCreating(true)}>Create profile</button> : null}
            </div>
            <section className="ws-section" aria-labelledby="ob-list">
              <h2 id="ob-list">Profiles</h2>
              {d.profiles.length ? (
                <ul className="ws-rows ws-card" style={{ padding: '4px 16px' }}>
                  {d.profiles.map((p: any) => (
                    <li key={p.engagementId}>
                      <a className="ws-row" href={`/app/onboarding/${p.engagementId}`} style={{ display: 'block' }}>
                        <span className="ws-row-title">{p.name}</span>
                        <span className="ws-row-support">{p.next ? `Next: ${p.stages.find((s: Stage) => s.key === p.next)?.label}` : 'Project active in Studio'} · {p.doneCount} of 7 done</span>
                        <ol className="ws-mini" aria-label={`${p.name} onboarding stages`}>
                          {p.stages.map((s: Stage) => (
                            <li key={s.key} className={s.state}><Mark state={s.state} /><span>{s.label}<span className="visually-hidden">{s.state === 'done' ? ' (done)' : s.state === 'next' ? ' (next)' : ' (not started)'}</span></span></li>
                          ))}
                        </ol>
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="No prospect profiles yet." why="A profile appears when a booked call creates one, or when you create one from a cold call or from scratch." />
              )}
            </section>
          </>
        )}
      </View>
      <CreateProfile open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

function CreateProfile({ open, onClose }: { open: boolean; onClose: () => void }) {
  const a = useAction();
  const [f, setF] = useState({ businessName: '', contactName: '', contactEmail: '', contactPhone: '', origin: 'cold_call', note: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      const r = await post<{ engagementId: string }>('/api/onboarding/profiles', {
        businessName: f.businessName, contactName: f.contactName || null, contactEmail: f.contactEmail || null, contactPhone: f.contactPhone || null, origin: f.origin, note: f.note || null,
      });
      onClose();
      navigate(`/app/onboarding/${r.engagementId}`);
    });
  };
  return (
    <Dialog open={open} title="Create profile" onClose={onClose}>
      <form className="ws ws-form" onSubmit={submit}>
        <fieldset className="ws-fieldset">
          <legend>Where this profile comes from</legend>
          <label className="ws-choice"><input type="radio" name="origin" value="cold_call" checked={f.origin === 'cold_call'} onChange={set('origin')} /> From a cold call</label>
          <label className="ws-choice"><input type="radio" name="origin" value="scratch" checked={f.origin === 'scratch'} onChange={set('origin')} /> From scratch</label>
        </fieldset>
        <label>Business name<input required maxLength={200} value={f.businessName} onChange={set('businessName')} /></label>
        <label>Contact name<input maxLength={200} value={f.contactName} onChange={set('contactName')} autoComplete="off" /></label>
        <label>Contact email<input type="email" maxLength={254} value={f.contactEmail} onChange={set('contactEmail')} autoComplete="off" /></label>
        <label>Business phone<input type="tel" maxLength={40} value={f.contactPhone} onChange={set('contactPhone')} autoComplete="off" /></label>
        <label>Notes from the call<textarea maxLength={4000} value={f.note} onChange={set('note')} /></label>
        <p className="ws-note">Creating a profile never starts a project and never contacts anyone.</p>
        <div className="ws-actions"><button type="submit" disabled={a.busy}>Create profile</button><button type="button" className="secondary" onClick={onClose}>Cancel</button></div>
        {a.node}
      </form>
    </Dialog>
  );
}

const TOPICS = [['discussed', 'What we discussed'], ['liked', 'What they liked'], ['goal', 'Goal'], ['concern', 'Concern'], ['other', 'Other']] as const;

function ProfilePage({ id }: { id: string }) {
  const [r, reload] = useResource<any>(`/api/onboarding/profiles/${id}`);
  return (
    <div className="ws">
      <p className="ws-crumb"><a href="/app/onboarding">Onboarding</a> / Profile</p>
      <View r={r} retry={reload} loading="Loading the profile">
        {(d) => (
          <>
            <h2 className="ws-title">{d.name}</h2>
            <span className="ws-sub">{d.engagement.title}</span>
            <div className="ws-cols ws-section">
              <section aria-labelledby="pf-flow">
                <h2 id="pf-flow" className="ws-h2">The next workflow</h2>
                <ol className="ws-steps ws-card">
                  {d.stages.map((s: Stage) => (
                    <li key={s.key} className={s.state}>
                      <Mark state={s.state} />
                      <span className="ws-row-text"><span className="ws-row-title">{s.label}</span><span className="ws-row-support">{s.support}</span></span>
                      <span className="tag">{s.state === 'next' ? 'Next' : s.state === 'done' ? <span className="visually-hidden">Done</span> : <span className="visually-hidden">Not started</span>}</span>
                    </li>
                  ))}
                </ol>
              </section>
              <div>
                <Readiness d={d} />
                <Activation d={d} reload={reload} />
              </div>
            </div>
            <div className="ws-cols">
              <Intelligence d={d} />
              <Meetings d={d} />
            </div>
            <Discovery d={d} id={id} reload={reload} />
            <Questionnaire d={d} id={id} reload={reload} />
            <BusinessPlan key={d.plan.latest?.version ?? 0} d={d} id={id} reload={reload} />
            <ProposalContract d={d} />
          </>
        )}
      </View>
    </div>
  );
}

function Readiness({ d }: { d: any }) {
  const pr = d.proposalReadiness;
  return (
    <section className="ws-card" aria-labelledby="pf-ready">
      <div className="ws-big"><h2 id="pf-ready" className="ws-h3">Proposal readiness</h2><strong>{pr.score}<span className="ws-muted ws-small"> / 100</span></strong></div>
      <Bar percent={pr.score} label="Proposal readiness" />
      <ul className="ws-rows" style={{ marginTop: 12 }}>
        {pr.criteria.map((c: any) => (
          <li key={c.key}><div className="ws-row" style={{ padding: '10px 0', minHeight: 0 }}>
            <Mark state={c.met ? 'done' : 'pending'} className="ws-icon" />
            <span className="ws-row-text"><span className="ws-row-title" style={{ fontWeight: 500, fontSize: 15 }}>{c.label}</span>{c.detail ? <span className="ws-row-support">{c.detail}</span> : null}</span>
            <span className="ws-row-end">{c.points}/{c.weight}</span>
          </div></li>
        ))}
      </ul>
      <p className="ws-note">Each point comes from a stored record. Review the plan and mockups with the client before any price.</p>
    </section>
  );
}

const REQ: Record<string, string> = {
  proposal_accepted: 'Approved proposal accepted by the client', payment_verified: 'First payment verified', countersigned: 'Agreement signed and countersigned', onboarding_complete: 'Onboarding checklist complete',
};

function Activation({ d, reload }: { d: any; reload: () => void }) {
  const a = useAction();
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [waive, setWaive] = useState<string[]>([]);
  const missing: string[] = d.readiness.missing;
  const waivable: string[] = missing.filter((k) => k === 'payment_verified' || k === 'countersigned');
  const hard = missing.filter((k) => !waivable.includes(k));
  const activate = (override: boolean) => void a.run(async () => {
    await post(`/api/onboarding/profiles/${d.engagement.id}/activate`, override ? { confirm: true, override: { reason, waive } } : { confirm: true });
    setConfirming(false);
    reload();
  }, 'Project activated. It is now in Studio.');
  return (
    <section className="ws-card" aria-labelledby="pf-act" style={{ marginTop: 12 }}>
      <h2 id="pf-act" className="ws-h3">Activate project</h2>
      {d.activation ? (
        <>
          <p className="ws-note">Activated {shortDate(d.activation.created_at)} by {d.activation.activated_by}{d.activation.override ? ` with an owner exception: ${d.activation.override_reason}` : ''}.</p>
          <div className="ws-actions"><a className="button" href={`/app/studio/project/${d.activation.project_id}`}>Open in Studio</a></div>
        </>
      ) : (
        <>
          <ul className="ws-rows" style={{ marginTop: 8 }}>
            {d.readiness.items.map((i: any) => (
              <li key={i.key}><div className="ws-row" style={{ padding: '10px 0', minHeight: 0 }}>
                <Mark state={i.met || i.waiver ? 'done' : 'pending'} className="ws-icon" />
                <span className="ws-row-text"><span className="ws-row-title" style={{ fontWeight: 500, fontSize: 15 }}>{REQ[i.key]}</span>{i.waiver ? <span className="ws-row-support">Waived by the owner: {i.waiver.reason}</span> : null}</span>
              </div></li>
            ))}
          </ul>
          <p className="ws-note">Accept the onboarding items on the <a href={`/app/onboarding/checklists#onboarding-${d.engagement.id}`}>onboarding checklists</a> page.</p>
          {!d.canActivate ? <p className="ws-note">Only the owner activates a project.</p>
            : d.readiness.ready ? (
              <div className="ws-actions"><button type="button" onClick={() => setConfirming(true)}>Activate project</button></div>
            ) : (
              <p className="ws-note">{hard.length ? 'An accepted proposal and a completed onboarding checklist are always required.' : 'Payment and countersign can be excused only as an exception (owner, fresh confirmation and a reason).'}</p>
            )}
          {d.canActivate && !d.readiness.ready && !hard.length && waivable.length ? (
            <details className="ws-details" style={{ marginTop: 12 }}>
              <summary className="ws-row-support" style={{ marginTop: 0 }}>Activate as an exception</summary>
              <div className="ws-form" style={{ marginTop: 12 }}>
                <fieldset className="ws-fieldset">
                  <legend>Requirements to excuse</legend>
                  {waivable.map((k) => (
                    <label key={k} className="ws-choice"><input type="checkbox" checked={waive.includes(k)} onChange={(e) => setWaive(e.target.checked ? [...waive, k] : waive.filter((x) => x !== k))} /> {REQ[k]}</label>
                  ))}
                </fieldset>
                <label>Reason (recorded and audited)<textarea value={reason} minLength={10} maxLength={2000} onChange={(e) => setReason(e.target.value)} /></label>
                <div className="ws-actions"><button type="button" disabled={a.busy || reason.trim().length < 10 || !waive.length} onClick={() => activate(true)}>Activate with exception</button></div>
              </div>
            </details>
          ) : null}
        </>
      )}
      {a.node}
      <Dialog open={confirming} title="Activate this project?" onClose={() => setConfirming(false)}>
        <p>This moves {d.name} into Studio, creates the project, its War Room and a Growth Manager identity (no model runs). Nothing is sent to the client.</p>
        <div className="row wrap"><button type="button" disabled={a.busy} onClick={() => activate(false)}>Activate project</button><button type="button" className="secondary" onClick={() => setConfirming(false)}>Cancel</button></div>
        {a.node}
      </Dialog>
    </section>
  );
}

function Intelligence({ d }: { d: any }) {
  const c = d.contacts[0];
  return (
    <section className="ws-section" aria-labelledby="pf-intel">
      <h2 id="pf-intel">Lead intelligence</h2>
      <div className="ws-card">
        <dl className="ws-kv" style={{ marginTop: 0 }}>
          <dt>Contact</dt><dd>{c ? c.full_name : 'Not recorded'}</dd>
          <dt>Email</dt><dd>{c?.email ?? 'Not recorded'}</dd>
          <dt>Phone</dt><dd>{c?.phone ?? 'Not recorded'}</dd>
          <dt>Source</dt><dd>{d.lead ? d.lead.source.replace(/_/g, ' ') : 'Not recorded'}</dd>
          {(d.intelligence?.fields ?? []).slice(0, 12).map((f: any) => <FragmentKV key={f.key} k={f.key} v={f.value} />)}
        </dl>
        {!d.intelligence ? <p className="ws-note">No researched intelligence is linked to this profile yet. It appears when a call from Outreach books this meeting.</p> : null}
      </div>
    </section>
  );
}
const FragmentKV = ({ k, v }: { k: string; v: string }) => <><dt>{k.replace(/[_-]/g, ' ')}</dt><dd>{v}</dd></>;

function Meetings({ d }: { d: any }) {
  return (
    <section className="ws-section" aria-labelledby="pf-meet">
      <h2 id="pf-meet">Meeting and notes</h2>
      <div className="ws-card">
        <ul className="ws-rows">
          {d.meetings.map((m: any) => <li key={m.id}><Row title={m.starts_at ? new Date(m.starts_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: m.timezone }) : 'Time not set'} support={`${m.status.replace(/_/g, ' ')}${m.outcome ? ` · ${m.outcome}` : ''}`} /></li>)}
          {d.notes.map((n: any) => <li key={n.id}><Row title={n.body} support={`${n.author ?? 'Team'} · ${shortDate(n.created_at)}`} /></li>)}
        </ul>
        {!d.meetings.length && !d.notes.length ? <p className="ws-note" style={{ marginTop: 0 }}>No meeting booked and no notes yet.</p> : null}
      </div>
    </section>
  );
}

function Discovery({ d, id, reload }: { d: any; id: string; reload: () => void }) {
  const a = useAction();
  const [topic, setTopic] = useState('discussed');
  const [body, setBody] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => { await post(`/api/onboarding/profiles/${id}/discovery`, { topic, body }); setBody(''); reload(); }, 'Saved.');
  };
  return (
    <section className="ws-section" aria-labelledby="pf-disc">
      <h2 id="pf-disc">Discovery chat</h2>
      <div className="ws-cols">
        <form className="ws-card ws-form" onSubmit={submit}>
          <label>Topic<select value={topic} onChange={(e) => setTopic(e.target.value)}>{TOPICS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label>What was said<textarea required maxLength={8000} value={body} onChange={(e) => setBody(e.target.value)} /></label>
          <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" disabled={a.busy}>Save note</button></div>
          {a.node}
        </form>
        <div className="ws-card">
          {d.discovery.length ? (
            <ul className="ws-rows">{d.discovery.map((x: any) => <li key={x.id}><Row title={x.body} support={`${TOPICS.find((t) => t[0] === x.topic)?.[1]} · ${x.author ?? 'Team'} · ${shortDate(x.created_at)}`} /></li>)}</ul>
          ) : <p className="ws-note" style={{ marginTop: 0 }}>Type what you discussed and what the client liked. Agents use these notes to tailor the questionnaire once agent actions are allowed.</p>}
        </div>
      </div>
    </section>
  );
}

function Questionnaire({ d, id, reload }: { d: any; id: string; reload: () => void }) {
  const a = useAction();
  const q = d.questionnaire;
  const reviewed = (v: string) => q.reviews.find((r: any) => r.questionnaire_version_id === v);
  const contact = d.contacts.find((c: any) => c.email) ?? null;
  // Tailored templates belong to one profile; hide other profiles' ones.
  const own = `tailored-${String(d.engagement.id).replace(/-/g, '')}`;
  const published = q.published.filter((v: any) => !String(v.key ?? '').startsWith('tailored-') || v.key === own);
  const submitted = q.submissions.find((s: any) => s.status === 'submitted') || q.adaptive.find((s: any) => s.status === 'submitted');
  return (
    <section className="ws-section" aria-labelledby="pf-q">
      <h2 id="pf-q">Questionnaire</h2>
      <div className="ws-card">
        <p className="ws-note" style={{ marginTop: 0 }}>{submitted ? `Submitted ${shortDate(submitted.submitted_at)}.` : 'Not submitted yet.'} {submitted?.entry_channel === 'team' ? `Entered during a call by ${submitted.entered_by_name ?? 'a team member'}. ` : ''}Review a questionnaire before a private link is made. The link's message waits as a draft for approval; nothing is sent from here. For answers given by phone, use "Fill in during a call" below (the same questionnaire); the adaptive questionnaire stays on the <a href={`/app/outreach/client/${d.engagement.clientId}`}>company record</a>.</p>
        {published.length ? (
          <ul className="ws-rows" style={{ marginTop: 8 }}>
            {published.map((v: any) => {
              const rv = reviewed(v.id);
              return (
                <li key={v.id}>
                  <div className="ws-row">
                    <span className="ws-row-text"><span className="ws-row-title">{v.name} · version {v.version}</span>
                      <span className="ws-row-support">{v.questions} questions · {rv ? (rv.link_id ? 'Reviewed · private link created (draft message)' : 'Reviewed') : 'Not reviewed for this client'}</span></span>
                    <span className="ws-row-end">
                      {d.role === 'staff' ? null : !rv ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/onboarding/profiles/${id}/questionnaire-review`, { versionId: v.id }); reload(); }, 'Marked as reviewed.')}>Mark reviewed</button>
                        : !rv.link_id ? <button type="button" className="sm" disabled={a.busy || !contact} title={contact ? undefined : 'Add a contact with an email first'} onClick={() => void a.run(async () => { await post(`/api/onboarding/profiles/${id}/questionnaire-link`, { versionId: v.id, contactId: contact.id }); reload(); }, 'Private link created. Its message is a draft waiting for approval.')}>Create private link</button> : null}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : <p className="ws-note">No questionnaire is published yet. Build one under Team → Questionnaires.</p>}
        {a.node}
        <TailoredQuestionnaire id={id} reload={reload} />
      </div>
      <PhoneEntry d={d} id={id} reload={reload} />
    </section>
  );
}

function BusinessPlan({ d, id, reload }: { d: any; id: string; reload: () => void }) {
  const latest = d.plan.latest;
  const [draft, setDraft] = useState<Record<string, string>>(() => ({ ...(latest?.sections ?? {}) }));
  const [summary, setSummary] = useState('');
  const a = useAction();
  const save = (markReady: boolean) => void a.run(async () => {
    await post(`/api/onboarding/profiles/${id}/plan`, { basedOnVersion: latest?.version ?? 0, sections: draft, changeSummary: summary || (markReady ? 'Ready for presentation' : 'Edited'), markReady });
    setSummary('');
    reload();
  }, markReady ? 'Saved as a new version and marked ready.' : 'Saved as a new version.');
  return (
    <section className="ws-section" aria-labelledby="pf-plan">
      <h2 id="pf-plan">Business plan &amp; mockups</h2>
      <div className="ws-card">
        <p className="ws-note" style={{ marginTop: 0 }}>{latest ? `Version ${latest.version} · ${latest.status === 'ready' ? 'ready for presentation' : 'draft'} · ${shortDate(latest.created_at)}` : 'No version yet.'} Every save is a new version. Use actual baselines; label modeled scenarios as such. No guarantees.</p>
        <PlanTools id={id} reload={reload} />
        <div className="ws-plan ws-form" style={{ marginTop: 12 }}>
          {d.plan.sections.map((s: any) => (
            <label key={s.key}>{s.label}<textarea value={draft[s.key] ?? ''} maxLength={20000} onChange={(e) => setDraft({ ...draft, [s.key]: e.target.value })} /></label>
          ))}
          <label>What changed<input value={summary} maxLength={300} onChange={(e) => setSummary(e.target.value)} /></label>
        </div>
        <div className="ws-actions">
          <button type="button" className="secondary" disabled={a.busy} onClick={() => save(false)}>Save draft</button>
          {d.role !== 'staff' ? <button type="button" disabled={a.busy} onClick={() => save(true)}>Save and mark ready</button> : null}
        </div>
        {a.node}
        <p className="ws-note">Visual mockups (website, social, ads) are not generated here yet: Design Studio previews are not built. Describe concepts in the section above and attach references in the company record.</p>
      </div>
    </section>
  );
}

function ProposalContract({ d }: { d: any }) {
  return (
    <section className="ws-section" aria-labelledby="pf-prop">
      <h2 id="pf-prop">Proposal, contract and payment</h2>
      <div className="ws-card">
        <ul className="ws-rows">
          {d.proposals.map((p: any) => <li key={p.id}><Row title={`Proposal version ${p.version}`} support={`${p.status}${p.has_options ? ' · tiers' : ''}`} /></li>)}
          {d.agreements.map((x: any) => <li key={x.id}><Row title={`Agreement version ${x.version}`} support={x.status.replace(/_/g, ' ')} /></li>)}
        </ul>
        {!d.proposals.length && !d.agreements.length ? <p className="ws-note" style={{ marginTop: 0 }}>No proposal yet.</p> : null}
        <div className="ws-actions"><a className="button secondary" href={`/app/outreach/client/${d.engagement.clientId}`}>Open proposal builder and contract</a></div>
        <p className="ws-note">Tiers (up to three), owner approval, the DocuSeal agreement and the Stripe payment link live in the company record. Sending stays off until the owner approves and the integration flags are on.</p>
      </div>
    </section>
  );
}
