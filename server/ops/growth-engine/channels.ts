import type { Ctx } from '../context';
import { many, one } from '../db';
import { busyFor, candidateSlots, label as slotLabel, pickTwo } from '../scheduling';
import type { SettingsRow } from './control';
import { classifyReply, type ReplyClass } from './model';
import { rebatch, registerProducer, type Draft, type JobRow, type Produced } from './pipeline';
import type { EvidenceRef } from './reviewers';
import { writeLead, type WriteResult } from './writer';

// The specialists for each channel (brief §5). They are deterministic:
// they read real records, cite evidence for every claim, and write drafts.
// They never send, publish, spend or hire; external drafts become actions
// that wait for the owner (or an explicit owner policy).

const cap = (n: unknown, d: number, max: number) => Math.max(1, Math.min(max, Number.isInteger(n) ? Number(n) : d));
const footerOf = (s: SettingsRow) => ({
  name: s.sender?.name ?? '', business: s.sender?.business ?? '', address: s.sender?.address ?? '', reply_to: s.sender?.reply_to ?? '',
  opt_out: 'If you would rather not hear from us, reply "stop" and we will not contact you again.',
});
const senderMissing = (s: SettingsRow) => !s.sender?.business?.trim() || !s.sender?.address?.trim()
  ? 'Set the sender name and postal address in Growth settings before email drafts can go for approval (owner task OT-GROWTH-03).' : undefined;

// ── Business prospecting ───────────────────────────────────────────────
interface OppRow { id: string; business_id: string; name: string; industry: string | null; hq_city: string | null; website: string | null; phone_e164: string | null; why_call: string | null; best_question: string | null; recommended_offer: string | null; email: string | null; contact_name: string | null; status: string; has_card: boolean; has_email: boolean }

async function currentPitch(ctx: Ctx, orgId: string): Promise<{ key: string; opener: string } | null> {
  const p = await one<{ key: string; body: { opener_line?: string } }>(ctx.db, `select t.key, v.body from ops.lie_pitch_templates t join ops.lie_pitch_versions v on v.template_id=t.id and v.version=t.current_version
      where t.organization_id=$1 and t.archived_at is null order by (t.key='mil_pitch') desc, t.created_at limit 1`, [orgId]);
  return p?.body.opener_line ? { key: p.key, opener: p.body.opener_line } : null;
}

export async function prospectingDrafts(ctx: Ctx, job: JobRow, s: SettingsRow): Promise<Produced> {
  const orgId = job.organization_id;
  const limit = cap(job.input.limit, 20, 50);
  const opps = await many<OppRow>(ctx.db, `
    select o.id, o.business_id, b.name, b.industry, b.hq_city, b.website, b.phone_e164, o.why_call, o.best_question, o.recommended_offer, o.status, i.email, i.contact_name,
           exists (select 1 from ops.ge_artifacts a where a.organization_id=o.organization_id and a.subject_id=o.id and a.kind='call_card' and a.status in ('drafted','validated','revise','escalated','approved_internal','pending_owner','held')) has_card,
           exists (select 1 from ops.ge_artifacts a where a.organization_id=o.organization_id and a.subject_id=o.id and a.kind='email_draft' and a.status not in ('canceled','blocked')) has_email
      from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id left join ops.lie_interest i on i.opportunity_id=o.id
     where o.organization_id=$1 and o.approval_status='approved'
       and o.status in ('qualified','no_answer','voicemail','gatekeeper','callback','interested')
       ${job.input.campaignId ? 'and o.campaign_id=$3' : ''}
       and (not exists (select 1 from ops.ge_artifacts a where a.organization_id=o.organization_id and a.subject_id=o.id and a.kind='call_card' and a.status in ('drafted','validated','revise','escalated','approved_internal','pending_owner','held'))
            or (i.email is not null and not exists (select 1 from ops.ge_artifacts a where a.organization_id=o.organization_id and a.subject_id=o.id and a.kind='email_draft' and a.status not in ('canceled','blocked'))))
     order by (i.email is not null) desc, o.created_at limit $2`, job.input.campaignId ? [orgId, limit, job.input.campaignId] : [orgId, limit]);
  const pitch = await currentPitch(ctx, orgId);
  const drafts: Draft[] = [];
  for (const o of opps) {
    const findings = await many<{ id: string; observed: string; customer_task: string; source_url: string | null; checked_at: Date; strength: number; basis: string }>(ctx.db,
      `select id, observed, customer_task, source_url, checked_at, strength, basis from ops.lie_findings where organization_id=$1 and business_id=$2 and status in ('open','confirmed') order by strength desc, checked_at desc limit 3`, [orgId, o.business_id]);
    const evidence: EvidenceRef[] = findings.map((f) => ({ id: f.id, type: 'finding', observed: f.observed, url: f.source_url, checked_at: new Date(f.checked_at).toISOString() }));
    // Real AI research and drafting when it's on and within the ceiling;
    // otherwise the deterministic template below, with the reason kept.
    const ai: WriteResult = await writeLead(ctx, orgId, job.id, {
      opportunityId: o.id, businessId: o.business_id, name: o.name, industry: o.industry, town: o.hq_city, website: o.website,
      whyCall: o.why_call, bestQuestion: o.best_question, offer: o.recommended_offer, contactName: o.contact_name, hasEmail: !!o.email && !o.has_email,
      findings: findings.map((f) => ({ id: f.id, observed: f.observed, customer_task: f.customer_task, source_url: f.source_url, basis: f.basis })),
    });
    const written = ai.ok
      ? { by: 'ai', model: ai.meta.model, provider: ai.meta.provider, cost_minor: ai.meta.cost_minor, input_tokens: ai.meta.input_tokens, output_tokens: ai.meta.output_tokens, price_verified: ai.meta.price_verified }
      : { by: 'template', note: ai.reason, ...(ai.meta ? { model: ai.meta.model, provider: ai.meta.provider, cost_minor: ai.meta.cost_minor } : {}) };
    const claims = ai.ok ? ai.draft.claims : findings.map((f) => ({ text: f.observed, evidence_id: f.id }));
    // Manual call card: the best next action for every eligible lead.
    if (!o.has_card) drafts.push({
      kind: 'call_card', subjectType: 'lie_opportunity', subjectId: o.id, evidence,
      content: {
        business: o.name, phone: o.phone_e164, town: o.hq_city, pitch: pitch?.key ?? null,
        opener: (pitch?.opener ?? '').replace('{company}', o.name).replace('{caller}', '[your name]'),
        why_call: ai.ok ? ai.draft.why_call : o.why_call ?? null, best_question: ai.ok ? ai.draft.best_question : o.best_question ?? null, offer: o.recommended_offer ?? null, claims,
        research: ai.ok ? ai.draft.summary : null,
        next_action: o.status === 'interested' && o.email ? 'Send the email below after the call' : 'Call (manual dialing)',
        written,
      },
    });
    // An email draft only when a person gave us their address (never guessed).
    if (o.email && !o.has_email) {
      const first = o.contact_name?.split(/\s+/)[0] ?? null;
      const lines = findings.map((f) => `- ${f.observed}`);
      drafts.push({
        kind: 'email_draft', subjectType: 'lie_opportunity_email', subjectId: o.id, evidence,
        hold: senderMissing(s),
        action: { kind: 'send_email', recipient: { email: o.email.toLowerCase(), name: o.contact_name, business: o.name } },
        content: {
          subject: ai.ok && ai.draft.email ? ai.draft.email.subject : `What I noticed on ${o.name}'s website`,
          body: ai.ok && ai.draft.email ? ai.draft.email.body : [`Hi ${first ?? 'there'},`, '', `Thanks for talking with me. Here is what I noticed when I looked at ${o.name}${o.website ? ` (${o.website})` : ''}:`, ...lines, '',
            'If it would help, I can put together a free preview of how these could be fixed. Just reply and let me know.'].join('\n'),
          claims, footer: footerOf(s), subject_business_id: o.business_id,
          written: ai.ok && ai.draft.email ? written : { ...written, by: 'template' },
        },
      });
    }
  }
  return { drafts, summary: opps.length ? `${opps.length} approved lead${opps.length === 1 ? '' : 's'} prepared` : 'No approved leads are waiting for a call card' };
}

/** Records a reply (sandbox entry or a provider webhook), once per provider event id. */
export async function recordReply(ctx: Ctx, orgId: string, i: { actionId?: string | null; businessId?: string | null; text: string; source: string; providerEventId: string }) {
  const cls: ReplyClass = classifyReply(i.text);
  let businessId = i.businessId ?? null;
  if (!businessId && i.actionId) businessId = (await one<{ b: string | null }>(ctx.db, `select payload->>'subject_business_id' b from ops.ge_actions where organization_id=$1 and id=$2`, [orgId, i.actionId]))?.b ?? null;
  if (businessId && !(await one(ctx.db, `select 1 from ops.lie_businesses where organization_id=$1 and id=$2`, [orgId, businessId]))) businessId = null;
  const r = await one<{ id: string }>(ctx.db, `insert into ops.ge_replies (organization_id, action_id, business_id, channel, classification, excerpt, source, provider_event_id) values ($1,$2,$3,'business_prospecting',$4,$5,$6,$7)
      on conflict (organization_id, provider_event_id) do nothing returning id`, [orgId, i.actionId ?? null, businessId, cls, i.text.slice(0, 500), i.source, i.providerEventId]);
  if (!r) {
    const prev = await one<{ id: string; classification: ReplyClass }>(ctx.db, `select id, classification from ops.ge_replies where organization_id=$1 and provider_event_id=$2`, [orgId, i.providerEventId]);
    return { id: prev!.id, classification: prev!.classification, replayed: true, effects: [] as string[] };
  }
  const effects: string[] = [];
  if (businessId && (cls === 'opt_out' || cls === 'bounce' || cls === 'no_interest')) {
    if (cls === 'opt_out') {
      await ctx.db.query(`insert into ops.lie_suppressions (organization_id, business_id, reason, source) values ($1,$2,'Replied asking not to be contacted','growth_reply')`, [orgId, businessId]);
      await ctx.db.query(`update ops.lie_opportunities set status='do_not_contact', updated_at=now() where organization_id=$1 and business_id=$2`, [orgId, businessId]);
      effects.push('suppressed');
    }
    // Stop everything still waiting for this business, in every channel.
    const why = `Reply: ${cls.replace('_', ' ')}`;
    const stopped = (await ctx.db.query<{ batch_id: string | null }>(`update ops.ge_actions set state='canceled', blocked_reason=$3, updated_at=now() where organization_id=$1 and payload->>'subject_business_id'=$2::text and state in ('pending_approval','approved','queued') returning batch_id`,
      [orgId, businessId, why])).rows;
    const n = stopped.length;
    // A waiting approval that held one of these is withdrawn; the rest of its items get a new exact batch.
    for (const bid of new Set(stopped.map((x) => x.batch_id).filter((x): x is string => !!x))) await rebatch(ctx.db, ctx, orgId, bid, `${why}; the other items were re-batched`);
    const cards = (await ctx.db.query(`update ops.ge_artifacts set status='canceled', validation=validation || $3::jsonb, updated_at=now() where organization_id=$1 and status in ('drafted','validated','revise','escalated','approved_internal','pending_owner','held')
        and subject_id in (select id from ops.lie_opportunities where organization_id=$1 and business_id=$2)`, [orgId, businessId, JSON.stringify({ code: 'reply', why })])).rowCount ?? 0;
    if (cards) effects.push(`${cards} prepared draft${cards === 1 ? '' : 's'} withdrawn`);
    const f = (await ctx.db.query(`update ops.lie_follow_ups set status='cancelled' where organization_id=$1 and status='open' and opportunity_id in (select id from ops.lie_opportunities where organization_id=$1 and business_id=$2)`, [orgId, businessId])).rowCount ?? 0;
    if (n) effects.push(`${n} waiting action${n === 1 ? '' : 's'} cancelled`);
    if (f) effects.push(`${f} follow-up${f === 1 ? '' : 's'} cancelled`);
  }
  return { id: r.id, classification: cls, replayed: false, effects };
}

// ── Website inquiries ──────────────────────────────────────────────────
export async function inquiryDrafts(ctx: Ctx, job: JobRow, s: SettingsRow): Promise<Produced> {
  const orgId = job.organization_id;
  const limit = cap(job.input.limit, 25, 50);
  const leads = await many<{ id: string; business_name: string; contact_name: string | null; contact_email: string | null; source: string; received_at: Date; submitted_snapshot: Record<string, unknown> }>(ctx.db,
    `select id, business_name, contact_name, contact_email, source, received_at, submitted_snapshot from ops.leads l
      where organization_id=$1 and status='new' and not is_demo and source in ('website_audit','website_booking','website_quiz')
        and not exists (select 1 from ops.ge_artifacts a where a.organization_id=l.organization_id and a.subject_id=l.id and a.kind='inquiry_reply' and a.status not in ('rejected','canceled','blocked'))
      order by received_at limit $2`, [orgId, limit]);
  // Two open times, checked against the calendar right now (never guessed).
  let times: string[] = [];
  let calendarNote: string | null = null;
  if (leads.length) {
    const organizer = await one<{ id: string }>(ctx.db, `select id from ops.memberships where organization_id=$1 and role='owner' and status='active' order by created_at limit 1`, [orgId]);
    if (organizer) {
      try {
        const rules = ctx.cfg.scheduling;
        const now = ctx.now();
        const busy = await busyFor(ctx, ctx.db, organizer.id, now, new Date(now.getTime() + (rules.horizonDays + 1) * 86_400_000));
        times = pickTwo(candidateSlots(rules, now, busy), rules.timezone).map((t) => slotLabel(t.start, rules.timezone));
      } catch (err) { calendarNote = (err as Error).message; }
    }
  }
  const drafts: Draft[] = leads.filter((l) => l.contact_email).map((l) => {
    const first = l.contact_name?.split(/\s+/)[0] ?? null;
    const asked = typeof l.submitted_snapshot?.message === 'string' ? String(l.submitted_snapshot.message).slice(0, 200) : null;
    return {
      kind: 'inquiry_reply', subjectType: 'lead', subjectId: l.id, evidence: [{ id: l.id, type: 'inquiry', observed: `${l.source.replace('_', ' ')} from ${l.business_name}`, checked_at: new Date(l.received_at).toISOString() }],
      action: { kind: 'send_ack' as const, recipient: { email: l.contact_email!.toLowerCase(), name: l.contact_name, business: l.business_name } },
      content: {
        subject: `Thanks for reaching out, ${l.business_name}`,
        body: [`Hi ${first ?? 'there'},`, '', `Thanks for getting in touch about ${l.business_name}.${asked ? ' I read your note and will come prepared.' : ''}`,
          times.length ? `I have time for a short call on ${times.join(' or ')}. Reply with the one that works, or suggest another time.` : 'What time works for a short call this week?', '', 'Talk soon.'].join('\n'),
        received_at: new Date(l.received_at).toISOString(), times, footer: footerOf(s),
      },
    };
  });
  const noEmail = leads.length - drafts.length;
  return { drafts, summary: `${drafts.length} inquiry repl${drafts.length === 1 ? 'y' : 'ies'} drafted${noEmail ? `; ${noEmail} without an email (call them)` : ''}`, blocker: calendarNote ? `Calendar: ${calendarNote}` : null, detail: { times: times.length } };
}

// ── Organic marketing ──────────────────────────────────────────────────
export const MIN_SAMPLE = 20;

export async function organicDrafts(ctx: Ctx, job: JobRow): Promise<Produced> {
  const orgId = job.organization_id;
  // Aggregate, anonymous research only: one trade with a large enough sample.
  const rows = await many<{ industry: string; total: number; finding_key: string; customer_task: string; n: number }>(ctx.db, `
    with base as (select b.id, b.industry from ops.lie_businesses b where b.organization_id=$1 and b.industry is not null and b.created_at > now() - interval '120 days'),
         tot as (select industry, count(*)::int total from base group by industry),
         f as (select base.industry, f.finding_key, min(f.customer_task) customer_task, count(distinct f.business_id)::int n from ops.lie_findings f join base on base.id=f.business_id where f.organization_id=$1 and f.basis='observed' group by 1, 2)
    select f.industry, tot.total, f.finding_key, f.customer_task, f.n from f join tot using (industry) where tot.total >= $2 order by f.n desc limit 3`, [orgId, MIN_SAMPLE]);
  if (!rows.length) return { drafts: [], summary: `Not enough research yet for an honest number (needs at least ${MIN_SAMPLE} researched businesses in one trade).` };
  const top = rows[0];
  const ev: EvidenceRef[] = [{ id: `agg:${top.industry}:${top.finding_key}`, type: 'aggregate', observed: `${top.n} of ${top.total} ${top.industry} websites researched in the last 120 days: ${top.customer_task}`, checked_at: ctx.now().toISOString() }];
  const stat = `${top.n} of the ${top.total} ${top.industry} websites we looked at`;
  const week = ctx.now().toISOString().slice(0, 10);
  const mk = (kind: string, content: Record<string, unknown>, action = false): Draft => ({ kind, subjectType: 'content_week', subjectId: null, evidence: ev, content: { week, ...content, claims: [{ text: stat, evidence_id: ev[0].id }] }, ...(action ? { action: { kind: 'publish_post' as const, recipient: { platform: 'owner_choice' } } } : {}) });
  return {
    drafts: [
      mk('article_brief', { title: `What we found on ${top.total} local ${top.industry} websites`, angle: `${stat}: ${top.customer_task.toLowerCase()}`, outline: ['What we checked and how', 'What we found (with the numbers)', 'Why it matters to a customer', 'What to fix first'], note: 'Aggregate only: no business is named.' }),
      mk('post_draft', { body: `We looked at ${top.total} local ${top.industry} websites. ${stat} had this problem: ${top.customer_task.toLowerCase()}. Is yours one of them?` }, true),
      mk('post_draft', { body: `A quick check for ${top.industry} owners: ${top.customer_task}. ${stat} missed it.` }, true),
      mk('profile_update', { body: 'Business profile: add this week\'s article link and confirm hours, services and booking link are current.', checklist: ['Hours', 'Services list', 'Booking link', 'One new photo'] }),
    ],
    summary: `Week of ${week}: 1 article brief, 2 posts, 1 profile update from ${top.total} researched ${top.industry} businesses`,
  };
}

// ── Referrals ──────────────────────────────────────────────────────────
export async function referralDrafts(ctx: Ctx, job: JobRow, s: SettingsRow): Promise<Produced> {
  const orgId = job.organization_id;
  const rows = await many<{ project_id: string; client_id: string; client_name: string; email: string | null; full_name: string | null; updated_at: Date }>(ctx.db, `
    select p.id project_id, p.client_id, cl.name client_name, ct.email, ct.full_name,
           coalesce((select max(e.occurred_at) from ops.audit_events e where e.organization_id=p.organization_id and e.subject_type='project' and e.subject_id=p.id), p.created_at) updated_at
      from ops.projects p join ops.clients cl on cl.id=p.client_id
      left join ops.contacts ct on ct.client_id=p.client_id and ct.is_primary and ct.archived_at is null
     where p.organization_id=$1 and p.status='completed'
       and not exists (select 1 from ops.ge_artifacts a where a.organization_id=p.organization_id and a.kind='referral_ask' and a.subject_id=p.client_id
         and (a.status not in ('rejected','canceled','blocked') or a.created_at > now() - interval '90 days'))
     order by updated_at desc limit $2`, [orgId, cap(job.input.limit, 10, 25)]);
  const drafts: Draft[] = rows.filter((r) => r.email).map((r) => ({
    kind: 'referral_ask', subjectType: 'client', subjectId: r.client_id,
    evidence: [{ id: r.project_id, type: 'project', observed: `Project for ${r.client_name} completed`, checked_at: new Date(r.updated_at).toISOString() }],
    hold: senderMissing(s),
    action: { kind: 'send_referral_ask' as const, recipient: { email: r.email!.toLowerCase(), name: r.full_name, business: r.client_name } },
    content: {
      subject: `A quick favor, ${r.client_name}`,
      body: [`Hi ${r.full_name?.split(/\s+/)[0] ?? 'there'},`, '', 'Thank you again for working with us. If you have a minute, an honest review of your experience would help other owners decide. Good or not, we read every one.',
        '', 'And if you know another owner who could use help with their website, we would be glad to talk with them.'].join('\n'),
      footer: footerOf(s),
    },
  }));
  return { drafts, summary: `${drafts.length} client${drafts.length === 1 ? '' : 's'} at a milestone with no recent ask` };
}

// ── Paid advertising ───────────────────────────────────────────────────
export interface StopRule { max_total_minor: number; no_lead_after_minor: number; max_cpl_minor: number; min_leads_for_cpl: number }
/** Simulated stop-loss: which rule, if any, says pause. Never raises budgets. */
export function evaluateStopLoss(r: StopRule, m: { spendMinor: number; leads: number }): string | null {
  if (m.spendMinor >= r.max_total_minor) return 'total_cap_reached';
  if (m.leads === 0 && m.spendMinor >= r.no_lead_after_minor) return 'no_leads_after_spend';
  if (m.leads >= r.min_leads_for_cpl && m.spendMinor / m.leads > r.max_cpl_minor) return 'cost_per_lead_too_high';
  return null;
}

export async function paidDrafts(_ctx: Ctx, job: JobRow): Promise<Produced> {
  const i = job.input as { trade?: string; town?: string; total_minor?: number; days?: number };
  if (!i.trade || !i.total_minor || !i.days) return { drafts: [], summary: 'No ad account is connected, so there is nothing to report. Ask the Chief of Staff for a campaign draft with a trade, town, total budget and days.' };
  const total = Math.max(500, Math.min(100_000, Math.round(i.total_minor)));
  const days = Math.max(3, Math.min(30, Math.round(i.days)));
  const rule: StopRule = { max_total_minor: total, no_lead_after_minor: Math.round(total / 2), max_cpl_minor: Math.round(total / 4), min_leads_for_cpl: 3 };
  return {
    drafts: [{
      kind: 'campaign_draft', subjectType: null, subjectId: null, evidence: [],
      action: { kind: 'launch_ad', recipient: { account: 'not connected' } },
      content: {
        status: 'paused draft', trade: i.trade, town: i.town ?? null, objective: 'Booked calls from local owners',
        total_budget_minor: total, daily_budget_minor: Math.floor(total / days), days, currency: 'usd',
        stop_rule: rule, tracking: 'Not verified: no ad account or conversion tracking is connected',
        creative: `Is your ${i.trade} website losing you calls? We check it for free and show you what to fix.`,
      },
    }],
    summary: `Paused draft: ${i.trade}${i.town ? ` in ${i.town}` : ''}, $${(total / 100).toFixed(0)} over ${days} days, with a stop rule. Nothing launches without your approval and a connected account.`,
  };
}

// ── Recruitment ────────────────────────────────────────────────────────
export const CAPACITY_RULE = { waiting: 40, days: 7 };
export async function recruitmentDrafts(ctx: Ctx, job: JobRow): Promise<Produced> {
  const orgId = job.organization_id;
  const r = (await one<{ waiting: number; reps: number }>(ctx.db, `
    select (select count(*)::int from ops.lie_opportunities where organization_id=$1 and approval_status='approved' and status='qualified' and last_attempt_at is null and created_at < now() - ($2 || ' days')::interval) waiting,
           (select count(*)::int from ops.memberships where organization_id=$1 and status='active' and role in ('owner','manager','staff')) reps`, [orgId, String(CAPACITY_RULE.days)]))!;
  const evidence: EvidenceRef[] = [{ id: `capacity:${ctx.now().toISOString().slice(0, 10)}`, type: 'capacity', observed: `${r.waiting} approved leads waiting more than ${CAPACITY_RULE.days} days with no call; ${r.reps} active team members`, checked_at: ctx.now().toISOString() }];
  if (r.waiting < CAPACITY_RULE.waiting) return { drafts: [], summary: `Capacity is fine: ${r.waiting} leads have waited more than ${CAPACITY_RULE.days} days (the proposed trigger is ${CAPACITY_RULE.waiting}).`, detail: r };
  return {
    drafts: [
      { kind: 'role_draft', subjectType: null, subjectId: null, evidence, action: { kind: 'post_job', recipient: { board: 'owner_choice' } },
        content: { title: 'Appointment setter (part-time)', why: evidence[0].observed, tasks: ['Call approved leads from the call queue', 'Log every outcome', 'Book meetings with interested owners'],
          note: 'Pay, terms and every hiring decision are yours. Training must be certified before a rep sees lead contact details.' } },
      { kind: 'rubric', subjectType: null, subjectId: null, evidence,
        content: { criteria: [{ name: 'Clear phone manner', weight: 3 }, { name: 'Follows a written script honestly', weight: 3 }, { name: 'Logs outcomes accurately', weight: 2 }, { name: 'Availability for the call hours', weight: 2 }],
          excluded: 'No protected attributes and nothing inferred about them; job-related skills only.' } },
    ],
    summary: `Capacity is short: ${r.waiting} leads waited more than ${CAPACITY_RULE.days} days. A role and rubric are drafted for you.`, detail: r,
  };
}

registerProducer('prospecting.outreach_draft', prospectingDrafts);
registerProducer('inquiries.triage', inquiryDrafts);
registerProducer('organic.plan', (ctx, job) => organicDrafts(ctx, job));
registerProducer('referrals.prepare', referralDrafts);
registerProducer('paid.analyze', (ctx, job) => paidDrafts(ctx, job));
registerProducer('recruitment.plan', (ctx, job) => recruitmentDrafts(ctx, job));
