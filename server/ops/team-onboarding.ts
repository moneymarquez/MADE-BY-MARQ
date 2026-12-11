import type { Queryable } from './db';
import { many, one, tx } from './db';
import type { Ctx, MembershipRef, Role } from './context';
import { requireOwnerStepUp, requireRole } from './authz';
import { audit } from './audit';
import { ApiError, conflict, denied, invalid, notFound } from './errors';
import { revokeUserSessions } from './auth/sessions';
import { BASIC_PRESET, CAPABILITIES } from './dialing';

// §13 Human onboarding, adapted from Mastermind's TeamOnboarding / access.ts
// (invited → account → paperwork → intake → submitted → changes_requested
// → active) onto MBM's membership lifecycle:
//
//   private expiring invite (team.ts, hashed, email-bound, one-time)
//   → account + MFA (claimInvitation; membership `review_requested`)
//   → paperwork   (team_documents: NDA / contractor / employee / tax form,
//                  prepared and verified by the owner in self-hosted
//                  DocuSeal; nothing is sent from here)
//   → profile     (resumable: preferred name, timezone, availability)
//   → assessment  (adaptive: only the questions for the role track, and
//                  follow-ups only when an earlier answer makes them relevant)
//   → submitted   → owner review: approve / request corrections / decline
//   → training    (membership active; dialing and scoped work stay off)
//   → active      (owner activates after role training and practical)
//
// The person can use these routes while `review_requested`, which every
// other internal route refuses. Every decision is owner + step-up, in one
// transaction, audited.

export const TRACKS = ['sales', 'design', 'development', 'marketing', 'operations'] as const;
export type Track = (typeof TRACKS)[number];
export const DOC_KINDS = ['nda', 'contractor_agreement', 'employee_agreement', 'tax_form', 'other'] as const;
export const DOC_TITLES: Record<(typeof DOC_KINDS)[number], string> = {
  nda: 'Confidentiality agreement (NDA)', contractor_agreement: 'Independent contractor agreement', employee_agreement: 'Employment agreement', tax_form: 'Tax form (W-9 or W-8BEN)', other: 'Other document',
};
export const STAGES = ['paperwork', 'profile', 'assessment', 'submitted', 'corrections', 'training', 'active', 'declined', 'offboarded'] as const;
export type Stage = (typeof STAGES)[number];

export interface Question {
  key: string;
  prompt: string;
  type: 'text' | 'long' | 'choice' | 'multi' | 'number' | 'url';
  options?: string[];
  required?: boolean;
  tracks: readonly Track[] | 'all';
  /** Shown only when another answer is one of these values. */
  showIf?: { key: string; in: string[] };
  hint?: string;
}

const CREATIVE: Track[] = ['design', 'development', 'marketing'];
export const ASSESSMENT: Question[] = [
  { key: 'calling_experience', prompt: 'How much phone sales experience do you have?', type: 'choice', options: ['None yet', 'Less than a year', '1–3 years', 'More than 3 years'], required: true, tracks: ['sales'] },
  { key: 'calls_per_day', prompt: 'On a normal day, how many calls did you make?', type: 'number', tracks: ['sales'], showIf: { key: 'calling_experience', in: ['Less than a year', '1–3 years', 'More than 3 years'] } },
  { key: 'crm_tools', prompt: 'Which sales tools have you used?', type: 'multi', options: ['HubSpot', 'GoHighLevel', 'Salesforce', 'Close', 'None', 'Other'], tracks: ['sales'] },
  { key: 'objection', prompt: 'A business owner says “we already have a website guy.” What do you say next?', type: 'long', required: true, tracks: ['sales'] },
  { key: 'portfolio_url', prompt: 'Link to your portfolio or recent work', type: 'url', required: true, tracks: CREATIVE, hint: 'An https link. Share only work you are allowed to show.' },
  { key: 'design_focus', prompt: 'What do you design?', type: 'multi', options: ['Websites', 'Logos and brand', 'Social media', 'Ads'], required: true, tracks: ['design'] },
  { key: 'design_tools', prompt: 'Which design tools do you use every week?', type: 'multi', options: ['Figma', 'Adobe Illustrator', 'Adobe Photoshop', 'Canva', 'Framer', 'Webflow', 'Other'], tracks: ['design'] },
  { key: 'stack', prompt: 'Which of these have you shipped to production?', type: 'multi', options: ['React', 'TypeScript', 'Node.js', 'Postgres', 'Shopify', 'WordPress', 'Other'], required: true, tracks: ['development'] },
  { key: 'github_url', prompt: 'GitHub profile (optional)', type: 'url', tracks: ['development'] },
  { key: 'channels', prompt: 'Which channels have you run?', type: 'multi', options: ['Meta ads', 'Google ads', 'SEO', 'Email', 'Organic social'], required: true, tracks: ['marketing'] },
  { key: 'managed_budget', prompt: 'Largest monthly ad budget you managed', type: 'choice', options: ['Less than $1,000', '$1,000–$10,000', 'More than $10,000'], tracks: ['marketing'], showIf: { key: 'channels', in: ['Meta ads', 'Google ads'] } },
  { key: 'ops_tools', prompt: 'Which operations tools do you use?', type: 'multi', options: ['Google Workspace', 'Notion', 'Airtable', 'Zapier', 'n8n', 'QuickBooks', 'Other'], tracks: ['operations'] },
  { key: 'process_example', prompt: 'Describe a process you improved and what changed.', type: 'long', required: true, tracks: ['operations'] },
  { key: 'ai_proficiency', prompt: 'How do you use AI tools in your work today?', type: 'choice', options: ['I don’t yet', 'Occasionally', 'Every day', 'I build workflows with them'], required: true, tracks: 'all' },
  { key: 'ai_tools', prompt: 'Which AI tools?', type: 'multi', options: ['ChatGPT', 'Claude', 'Gemini', 'Copilot', 'Midjourney', 'Other'], tracks: 'all', showIf: { key: 'ai_proficiency', in: ['Occasionally', 'Every day', 'I build workflows with them'] } },
  { key: 'comp_model', prompt: 'How do you prefer to be paid?', type: 'choice', options: ['Hourly', 'Commission', 'Base plus commission', 'Per project', 'Not sure yet'], required: true, tracks: 'all' },
  { key: 'comp_expectation', prompt: 'What are your compensation expectations?', type: 'text', required: true, tracks: 'all', hint: 'For example $20/hour, or 10% commission. The owner sets compensation.' },
];

export const TRAINING: Record<Track | 'common', Array<{ key: string; title: string; who: 'self' | 'owner' }>> = {
  common: [
    { key: 'handbook', title: 'Read the Made by Marq operating handbook', who: 'self' },
    { key: 'privacy', title: 'Client data and privacy rules acknowledged', who: 'self' },
    { key: 'academy_sop', title: 'Academy: role SOP reviewed', who: 'self' },
  ],
  sales: [
    { key: 'pitch_library', title: 'Approved pitch library and objection handling studied', who: 'self' },
    { key: 'practical', title: 'Practice call certified by the owner', who: 'owner' },
  ],
  design: [{ key: 'brand_standards', title: 'Brand standards and review process studied', who: 'self' }, { key: 'practical', title: 'Practice deliverable certified by the owner', who: 'owner' }],
  development: [{ key: 'repo_standards', title: 'Repository, testing and deploy rules studied', who: 'self' }, { key: 'practical', title: 'Practice task certified by the owner', who: 'owner' }],
  marketing: [{ key: 'spend_rules', title: 'Ad spend and approval rules studied', who: 'self' }, { key: 'practical', title: 'Practice campaign plan certified by the owner', who: 'owner' }],
  operations: [{ key: 'sop_rules', title: 'SOP and Task Desk rules studied', who: 'self' }, { key: 'practical', title: 'Practice task certified by the owner', who: 'owner' }],
};
export const trainingFor = (t: Track | null) => [...TRAINING.common, ...(t ? TRAINING[t] : [])];

export const WELCOME_STEPS = ['install', 'walkthrough', 'how_it_works', 'start_here'] as const;

interface Row {
  id: string; organization_id: string; membership_id: string; stage: Stage; track: Track | null; profile: Record<string, unknown>; assessment: Record<string, unknown>;
  submitted_at: Date | null; review_note: string | null; decided_at: Date | null; training: Record<string, string>; training_completed_at: Date | null;
  welcome: Record<string, string>; activated_at: Date | null; version: number; updated_at: Date;
}

/** The person themself while onboarding: aal2, an internal membership that
 *  is waiting for review or active. Offboarded/suspended get nothing. */
function self(ctx: Ctx): MembershipRef {
  const p = ctx.principal;
  if (p.kind !== 'user') throw new ApiError(401, 'unauthenticated', 'Sign in to continue.');
  if (p.aal !== 'aal2') throw new ApiError(401, 'mfa_required', 'Verify your authenticator code to continue.');
  const m = p.membership;
  if (!m || m.role === 'client') throw denied('Your account is not part of the team yet.', 'no_membership');
  if (m.status !== 'review_requested' && m.status !== 'active') throw denied('Your access has ended or is suspended.', m.status);
  return m;
}

export function visibleQuestions(track: Track | null, answers: Record<string, unknown>): Question[] {
  if (!track) return [];
  return ASSESSMENT.filter((q) => (q.tracks === 'all' || q.tracks.includes(track)) && (!q.showIf || matches(answers[q.showIf.key], q.showIf.in)));
}
const matches = (v: unknown, xs: string[]) => (Array.isArray(v) ? v.some((x) => xs.includes(String(x))) : typeof v === 'string' && xs.includes(v));

async function ensureRow(q: Queryable, m: Pick<MembershipRef, 'id' | 'organizationId' | 'status'>): Promise<Row> {
  await q.query(`insert into ops.team_onboarding (organization_id, membership_id, stage) values ($1,$2,$3) on conflict (organization_id, membership_id) do nothing`,
    [m.organizationId, m.id, m.status === 'active' ? 'active' : 'paperwork']);
  return (await one<Row>(q, `select * from ops.team_onboarding where organization_id=$1 and membership_id=$2`, [m.organizationId, m.id]))!;
}

async function docs(q: Queryable, orgId: string, membershipId: string) {
  return many<{ id: string; kind: string; title: string; status: string; provider_ref: string | null; note: string | null; updated_at: Date }>(q,
    `select id, kind, title, status, provider_ref, note, updated_at from ops.team_documents where organization_id=$1 and membership_id=$2
      order by created_at, array_position(array['nda','contractor_agreement','employee_agreement','tax_form','other'], kind), title`, [orgId, membershipId]);
}
const paperworkDone = (d: Array<{ status: string }>) => d.every((x) => x.status === 'signed' || x.status === 'waived');

/** Stage as shown: paperwork moves to profile as soon as every document is
 *  signed or waived (no write needed). */
function effective(r: Row, d: Array<{ status: string }>): Stage {
  return r.stage === 'paperwork' && paperworkDone(d) ? 'profile' : r.stage;
}

function view(r: Row, d: Awaited<ReturnType<typeof docs>>, _forOwner: boolean) {
  const stage = effective(r, d);
  const answers = r.assessment ?? {};
  const training = trainingFor(r.track).map((t) => ({ ...t, doneAt: r.training?.[t.key] ?? null }));
  return {
    membershipId: r.membership_id, stage, track: r.track, version: r.version,
    profile: r.profile ?? {},
    questions: visibleQuestions(r.track, answers).map(({ tracks: _t, ...q }) => q),
    answers,
    submittedAt: r.submitted_at, reviewNote: r.review_note, decidedAt: r.decided_at,
    documents: d,
    training, trainingComplete: training.every((t) => t.doneAt),
    welcome: WELCOME_STEPS.map((s) => ({ step: s, status: r.welcome?.[s] ?? null })),
    activatedAt: r.activated_at,
  };
}

// ── The person ───────────────────────────────────────────────────────────

export async function myOnboarding(ctx: Ctx) {
  const m = self(ctx);
  return tx(ctx.db, async (c) => {
    const r = await ensureRow(c, m);
    return view(r, await docs(c, m.organizationId, m.id), false);
  });
}

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const WINDOW = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;
export interface ProfileInput { preferredName?: string; timezone: string; availability: Partial<Record<(typeof DAYS)[number], string[]>>; hoursPerWeek?: number | null; startDate?: string | null }

function validProfile(p: ProfileInput) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: p.timezone }); } catch { throw invalid('Choose a valid time zone.'); }
  const availability: Record<string, string[]> = {};
  for (const [d, ws] of Object.entries(p.availability ?? {})) {
    if (!(DAYS as readonly string[]).includes(d)) throw invalid('Unknown day in availability.');
    for (const w of ws ?? []) {
      if (!WINDOW.test(w) || w.slice(0, 5) >= w.slice(6)) throw invalid('Write availability like 09:00-17:00.');
    }
    if (ws?.length) availability[d] = [...new Set(ws)].slice(0, 6);
  }
  if (p.hoursPerWeek != null && (!Number.isInteger(p.hoursPerWeek) || p.hoursPerWeek < 1 || p.hoursPerWeek > 80)) throw invalid('Hours per week is a whole number from 1 to 80.');
  if (p.startDate && !/^\d{4}-\d{2}-\d{2}$/.test(p.startDate)) throw invalid('Start date must be a date.');
  return { preferredName: (p.preferredName ?? '').trim().slice(0, 60) || null, timezone: p.timezone, availability, hoursPerWeek: p.hoursPerWeek ?? null, startDate: p.startDate ?? null };
}

/** Resumable: save as often as you like; `finish` moves on to the assessment. */
export async function saveProfile(ctx: Ctx, i: ProfileInput & { finish: boolean; expectedVersion: number }) {
  const m = self(ctx);
  const profile = validProfile(i);
  return tx(ctx.db, async (c) => {
    const r = await ensureRow(c, m);
    await c.query(`select 1 from ops.team_onboarding where id=$1 for update`, [r.id]);
    const d = await docs(c, m.organizationId, m.id);
    const stage = effective(r, d);
    if (r.version !== i.expectedVersion) throw conflict('stale', 'Your onboarding changed in another window. Reload to continue.');
    if (stage === 'paperwork') throw conflict('paperwork', 'Your paperwork has to be completed first.');
    if (!['profile', 'assessment', 'corrections', 'training', 'active'].includes(stage)) throw conflict('locked', 'Your answers are with the owner for review.');
    const next: Stage = i.finish && stage === 'profile' ? 'assessment' : stage;
    const u = await one<Row>(c, `update ops.team_onboarding set profile=$2, stage=$3, version=version+1, updated_at=now() where id=$1 returning *`, [r.id, JSON.stringify(profile), next]);
    await audit(c, ctx, { action: 'team.onboarding.profile', subjectType: 'membership', subjectId: m.id, outcome: 'succeeded', metadata: { stage: next, finished: i.finish } });
    return view(u!, d, false);
  });
}

function validAnswers(track: Track | null, raw: Record<string, unknown>, requireAll: boolean) {
  const out: Record<string, unknown> = {};
  // Visibility depends on answers, so resolve it against what was sent.
  const visible = visibleQuestions(track, raw);
  for (const q of visible) {
    const v = raw[q.key];
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) {
      if (requireAll && q.required) throw invalid(`Answer: ${q.prompt}`, { field: q.key });
      continue;
    }
    if (q.type === 'multi') {
      if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && q.options!.includes(x))) throw invalid(`Choose from the list: ${q.prompt}`, { field: q.key });
      out[q.key] = [...new Set(v)];
    } else if (q.type === 'choice') {
      if (typeof v !== 'string' || !q.options!.includes(v)) throw invalid(`Choose from the list: ${q.prompt}`, { field: q.key });
      out[q.key] = v;
    } else if (q.type === 'number') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0 || n > 1000) throw invalid(`Enter a whole number: ${q.prompt}`, { field: q.key });
      out[q.key] = n;
    } else if (q.type === 'url') {
      if (typeof v !== 'string' || !/^https:\/\/[^\s]{3,500}$/.test(v.trim())) throw invalid(`Enter an https link: ${q.prompt}`, { field: q.key });
      out[q.key] = v.trim();
    } else {
      if (typeof v !== 'string') throw invalid(`Answer in words: ${q.prompt}`, { field: q.key });
      out[q.key] = v.trim().slice(0, q.type === 'long' ? 2000 : 300);
    }
  }
  // Unknown keys and answers to hidden questions are dropped.
  return out;
}

export async function saveAssessment(ctx: Ctx, i: { answers: Record<string, unknown>; submit: boolean; expectedVersion: number }) {
  const m = self(ctx);
  return tx(ctx.db, async (c) => {
    const r = await ensureRow(c, m);
    await c.query(`select 1 from ops.team_onboarding where id=$1 for update`, [r.id]);
    const d = await docs(c, m.organizationId, m.id);
    const stage = effective(r, d);
    if (r.version !== i.expectedVersion) throw conflict('stale', 'Your onboarding changed in another window. Reload to continue.');
    if (stage !== 'assessment' && stage !== 'corrections') throw conflict('wrong_step', stage === 'submitted' ? 'Your answers are with the owner for review.' : 'Finish the earlier steps first.');
    if (!r.track) throw conflict('no_track', 'The owner has not chosen your role yet. Ask them to set it.');
    if (i.submit && !(r.profile as { timezone?: string }).timezone) throw conflict('profile', 'Finish your profile first.');
    const answers = validAnswers(r.track, i.answers, i.submit);
    const next: Stage = i.submit ? 'submitted' : stage;
    const u = await one<Row>(c, `update ops.team_onboarding set assessment=$2, stage=$3, submitted_at=case when $4 then now() else submitted_at end, version=version+1, updated_at=now() where id=$1 returning *`,
      [r.id, JSON.stringify(answers), next, i.submit]);
    await audit(c, ctx, { action: i.submit ? 'team.onboarding.submit' : 'team.onboarding.assessment', subjectType: 'membership', subjectId: m.id, outcome: 'succeeded', metadata: { questions: Object.keys(answers).length } });
    return view(u!, d, false);
  });
}

export async function tickTraining(ctx: Ctx, key: string) {
  const m = self(ctx);
  return tx(ctx.db, async (c) => {
    const r = await ensureRow(c, m);
    const item = trainingFor(r.track).find((t) => t.key === key);
    if (!item) throw invalid('Unknown training item.');
    if (item.who !== 'self') throw denied('The owner certifies this item.', 'owner_certifies');
    if (r.stage !== 'training' && r.stage !== 'active') throw conflict('wrong_step', 'Training starts after the owner approves your onboarding.');
    const u = await one<Row>(c, `update ops.team_onboarding set training = training || jsonb_build_object($2::text, now()), version=version+1, updated_at=now() where id=$1 returning *`, [r.id, key]);
    const complete = trainingFor(u!.track).every((t) => u!.training[t.key]);
    if (complete && !u!.training_completed_at) await c.query(`update ops.team_onboarding set training_completed_at=now() where id=$1`, [r.id]);
    await audit(c, ctx, { action: 'team.training.tick', subjectType: 'membership', subjectId: m.id, outcome: 'succeeded', metadata: { key } });
    return view((await one<Row>(c, `select * from ops.team_onboarding where id=$1`, [r.id]))!, await docs(c, m.organizationId, m.id), false);
  });
}

/** Welcome walkthrough. Each step is recorded on the server before the
 *  screen moves on; a failed save leaves the step open (the UI shows the
 *  error), so a failed load or save never reads as "welcome complete". */
export async function recordWelcome(ctx: Ctx, step: string, status: 'done' | 'skipped') {
  const m = self(ctx);
  if (!(WELCOME_STEPS as readonly string[]).includes(step)) throw invalid('Unknown welcome step.');
  if (m.status !== 'active') throw conflict('not_active', 'The welcome starts once the owner approves your onboarding.');
  return tx(ctx.db, async (c) => {
    const r = await ensureRow(c, m);
    const u = await one<Row>(c, `update ops.team_onboarding set welcome = welcome || jsonb_build_object($2::text, $3::text), version=version+1, updated_at=now() where id=$1 returning *`, [r.id, step, status]);
    await audit(c, ctx, { action: 'team.welcome.step', subjectType: 'membership', subjectId: m.id, outcome: 'succeeded', metadata: { step, status } });
    const v = view(u!, await docs(c, m.organizationId, m.id), false);
    return { welcome: v.welcome, complete: v.welcome.every((s) => s.status) };
  });
}

// ── Owner and manager ────────────────────────────────────────────────────

/** The pipeline: every internal person with their onboarding stage. People
 *  who were active before this pipeline existed show as `active`. */
export async function pipeline(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager');
  const rows = await many<{ id: string; email: string; display_name: string | null; role: Role; status: string; stage: Stage | null; track: Track | null; submitted_at: Date | null; updated_at: Date | null; docs_total: number; docs_done: number; created_at: Date }>(ctx.db,
    `select m.id, m.email, m.display_name, m.role, m.status, o.stage, o.track, o.submitted_at, o.updated_at, m.created_at,
            (select count(*)::int from ops.team_documents d where d.organization_id=m.organization_id and d.membership_id=m.id) docs_total,
            (select count(*)::int from ops.team_documents d where d.organization_id=m.organization_id and d.membership_id=m.id and d.status in ('signed','waived')) docs_done
       from ops.memberships m left join ops.team_onboarding o on o.organization_id=m.organization_id and o.membership_id=m.id
      where m.organization_id=$1 and m.role <> 'client' order by m.created_at desc`, [m.organizationId]);
  const invitations = await many(ctx.db,
    `select id, email, role, track, paperwork, expires_at, created_at from ops.invitations
      where organization_id=$1 and role not in ('client') and claimed_at is null and revoked_at is null and expires_at > now() order by created_at desc`, [m.organizationId]);
  const people = rows.map((r) => {
    const stage: Stage = r.status === 'offboarded' ? 'offboarded' : r.stage ? (r.stage === 'paperwork' && r.docs_total === r.docs_done ? 'profile' : r.stage) : r.status === 'review_requested' ? 'paperwork' : 'active';
    return { id: r.id, email: r.email, displayName: r.display_name, role: r.role, status: r.status, stage, track: r.track, submittedAt: r.submitted_at, updatedAt: r.updated_at ?? r.created_at, documents: { total: r.docs_total, done: r.docs_done } };
  });
  return { invitations, people, stages: STAGES, canDecide: m.role === 'owner' };
}

async function loadFor(ctx: Ctx, q: Queryable, membershipId: string) {
  const viewer = requireRole(ctx, 'owner', 'manager');
  const t = await one<{ id: string; organization_id: string; status: MembershipRef['status']; role: Role; user_id: string | null }>(q,
    `select id, organization_id, status, role, user_id from ops.memberships where id=$1 and organization_id=$2 and role <> 'client'`, [membershipId, viewer.organizationId]);
  if (!t) throw notFound('team member');
  return { viewer, target: t };
}

export async function onboardingDetail(ctx: Ctx, membershipId: string) {
  return tx(ctx.db, async (c) => {
    const { viewer, target } = await loadFor(ctx, c, membershipId);
    const r = await ensureRow(c, { id: target.id, organizationId: target.organization_id, status: target.status });
    return { ...view(r, await docs(c, target.organization_id, target.id), true), canDecide: viewer.role === 'owner', membershipStatus: target.status };
  });
}

/** Owner decision on a submitted onboarding, one transaction:
 *   approve      → stage training, membership active (scoped work and
 *                  dialing stay off until activation)
 *   corrections  → stage corrections with the owner's note
 *   decline      → stage declined, membership offboarded, sessions ended */
export async function decide(ctx: Ctx, membershipId: string, i: { decision: 'approve' | 'corrections' | 'decline'; note: string | null; expectedVersion: number }) {
  return tx(ctx.db, async (c) => {
    const owner = await requireOwnerStepUp(ctx, c, `team.onboarding.${i.decision}`);
    const { target } = await loadFor(ctx, c, membershipId);
    if (target.id === owner.id) throw invalid('You cannot review your own onboarding.');
    await ensureRow(c, { id: target.id, organizationId: target.organization_id, status: target.status });
    // Lock, then re-read, so two concurrent decisions cannot both pass the
    // version check (the second waits and then sees the new version).
    await c.query(`select 1 from ops.memberships where id=$1 for update`, [target.id]);
    const r = (await one<Row>(c, `select * from ops.team_onboarding where organization_id=$1 and membership_id=$2 for update`, [target.organization_id, target.id]))!;
    if (r.version !== i.expectedVersion) throw conflict('stale', 'This onboarding changed since you opened it. Reload and review again.');
    const d = await docs(c, target.organization_id, target.id);
    if (i.decision !== 'decline' && effective(r, d) !== 'submitted') throw conflict('not_submitted', 'There is nothing submitted to review.');
    if ((i.decision === 'corrections' || i.decision === 'decline') && !i.note?.trim()) throw invalid('Say what needs to change, or why.');
    let sessions = 0;
    if (i.decision === 'approve') {
      if (!paperworkDone(d)) throw conflict('paperwork', 'Every required document must be signed or waived first.');
      await c.query(`update ops.team_onboarding set stage='training', review_note=$2, decided_by=$3, decided_at=now(), version=version+1, updated_at=now() where id=$1`, [r.id, i.note, owner.id]);
      await c.query(`update ops.memberships set status='active', status_changed_at=now(), status_changed_by=$2 where id=$1 and status='review_requested'`, [target.id, owner.id]);
    } else if (i.decision === 'corrections') {
      await c.query(`update ops.team_onboarding set stage='corrections', review_note=$2, decided_by=$3, decided_at=now(), version=version+1, updated_at=now() where id=$1`, [r.id, i.note, owner.id]);
    } else {
      if (target.role === 'owner') throw invalid('Owners are not declined here.');
      await c.query(`update ops.team_onboarding set stage='declined', review_note=$2, decided_by=$3, decided_at=now(), version=version+1, updated_at=now() where id=$1`, [r.id, i.note, owner.id]);
      await c.query(`update ops.memberships set status='offboarded', status_changed_at=now(), status_changed_by=$2 where id=$1`, [target.id, owner.id]);
      if (target.user_id) sessions = await revokeUserSessions(c, target.user_id, 'onboarding declined');
    }
    // The note is the owner's words to the person; it is kept on the row, not in the audit log.
    await audit(c, ctx, { action: `team.onboarding.${i.decision}`, subjectType: 'membership', subjectId: target.id, outcome: 'succeeded', metadata: { sessions_revoked: sessions } });
    return { ok: true };
  });
}

/** Owner certifies an owner-only training item (the practical). */
export async function certifyTraining(ctx: Ctx, membershipId: string, key: string, done: boolean) {
  return tx(ctx.db, async (c) => {
    const owner = await requireOwnerStepUp(ctx, c, 'team.training.certify');
    const { target } = await loadFor(ctx, c, membershipId);
    const r = await ensureRow(c, { id: target.id, organizationId: target.organization_id, status: target.status });
    if (!trainingFor(r.track).some((t) => t.key === key)) throw invalid('Unknown training item.');
    if (r.stage !== 'training' && r.stage !== 'active') throw conflict('wrong_step', 'Training starts after approval.');
    if (done) await c.query(`update ops.team_onboarding set training = training || jsonb_build_object($2::text, now()), version=version+1, updated_at=now() where id=$1`, [r.id, key]);
    else await c.query(`update ops.team_onboarding set training = training - $2::text, training_completed_at=null, version=version+1, updated_at=now() where id=$1`, [r.id, key]);
    const u = (await one<Row>(c, `select * from ops.team_onboarding where id=$1`, [r.id]))!;
    if (trainingFor(u.track).every((t) => u.training[t.key]) && !u.training_completed_at) await c.query(`update ops.team_onboarding set training_completed_at=now() where id=$1`, [r.id]);
    await audit(c, ctx, { action: 'team.training.certify', subjectType: 'membership', subjectId: target.id, outcome: 'succeeded', metadata: { key, done, by: owner.id } });
    return onboardingDetailIn(ctx, c, target.id);
  });
}

async function onboardingDetailIn(ctx: Ctx, c: Queryable, membershipId: string) {
  const { viewer, target } = await loadFor(ctx, c, membershipId);
  const r = (await one<Row>(c, `select * from ops.team_onboarding where organization_id=$1 and membership_id=$2`, [target.organization_id, target.id]))!;
  return { ...view(r, await docs(c, target.organization_id, target.id), true), canDecide: viewer.role === 'owner', membershipStatus: target.status };
}

/** Activate scoped access after role training. A sales track without a
 *  dialing policy gets the basic preset (five calling capabilities). */
export async function activate(ctx: Ctx, membershipId: string) {
  return tx(ctx.db, async (c) => {
    const owner = await requireOwnerStepUp(ctx, c, 'team.onboarding.activate');
    const { target } = await loadFor(ctx, c, membershipId);
    const r = await ensureRow(c, { id: target.id, organizationId: target.organization_id, status: target.status });
    if (r.stage !== 'training') throw conflict('wrong_step', 'Activation follows the owner’s approval and role training.');
    if (target.status !== 'active') throw conflict('inactive', 'The membership is not active.');
    if (!trainingFor(r.track).every((t) => r.training?.[t.key])) throw conflict('training', 'Role training is not finished yet.');
    await c.query(`update ops.team_onboarding set stage='active', activated_by=$2, activated_at=now(), version=version+1, updated_at=now() where id=$1`, [r.id, owner.id]);
    let preset = false;
    if (r.track === 'sales') {
      const ins = await c.query(`insert into ops.dialing_policies (organization_id, membership_id, daily_call_goal, ${CAPABILITIES.map((x) => x.column).join(', ')}, updated_by)
          values ($1,$2,$3, ${CAPABILITIES.map((x) => String(BASIC_PRESET.capabilities[x.key])).join(', ')}, $4) on conflict (organization_id, membership_id) do nothing`,
        [target.organization_id, target.id, BASIC_PRESET.dailyCallGoal, owner.id]);
      preset = Boolean(ins.rowCount);
    }
    await audit(c, ctx, { action: 'team.onboarding.activate', subjectType: 'membership', subjectId: target.id, outcome: 'succeeded', metadata: { track: r.track, dialing_preset: preset } });
    return { ok: true, dialingPreset: preset };
  });
}

export async function setTrack(ctx: Ctx, membershipId: string, track: Track) {
  return tx(ctx.db, async (c) => {
    await requireOwnerStepUp(ctx, c, 'team.onboarding.track');
    const { target } = await loadFor(ctx, c, membershipId);
    const r = await ensureRow(c, { id: target.id, organizationId: target.organization_id, status: target.status });
    await c.query(`update ops.team_onboarding set track=$2, version=version+1, updated_at=now() where id=$1`, [r.id, track]);
    await audit(c, ctx, { action: 'team.onboarding.track', subjectType: 'membership', subjectId: target.id, outcome: 'succeeded', metadata: { from: r.track, to: track } });
    return { ok: true };
  });
}

// ── Paperwork (owner) ────────────────────────────────────────────────────

export async function addDocument(ctx: Ctx, membershipId: string, kind: (typeof DOC_KINDS)[number], title: string | null) {
  return tx(ctx.db, async (c) => {
    const owner = await requireOwnerStepUp(ctx, c, 'team.document.add');
    const { target } = await loadFor(ctx, c, membershipId);
    const r = await ensureRow(c, { id: target.id, organizationId: target.organization_id, status: target.status });
    const t = (title ?? '').trim() || DOC_TITLES[kind];
    const row = await one<{ id: string }>(c, `insert into ops.team_documents (organization_id, membership_id, kind, title, updated_by) values ($1,$2,$3,$4,$5)
        on conflict (organization_id, membership_id, kind, title) do nothing returning id`, [target.organization_id, target.id, kind, t, owner.id]);
    if (!row) throw conflict('exists', 'That document is already on the list.');
    // A new required document reopens the paperwork step if they were still before review.
    if (r.stage === 'profile' || r.stage === 'assessment') await c.query(`update ops.team_onboarding set stage='paperwork', version=version+1 where id=$1`, [r.id]);
    await audit(c, ctx, { action: 'team.document.add', subjectType: 'team_document', subjectId: row.id, outcome: 'succeeded', metadata: { kind, membership_id: target.id } });
    return { id: row.id };
  });
}

/** prepared: the owner prepared it in DocuSeal (reference only, never a
 *  link with a token); signed: the owner verified the signature there;
 *  waived: not applicable, with a reason. No send happens here. */
export async function setDocument(ctx: Ctx, documentId: string, i: { status: 'prepared' | 'signed' | 'waived'; providerRef: string | null; note: string | null }) {
  if (i.providerRef && !/^[A-Za-z0-9 _:#./-]{1,200}$/.test(i.providerRef)) throw invalid('Use the DocuSeal submission number or name, not a link.');
  if (i.providerRef && /^https?:/i.test(i.providerRef)) throw invalid('Use the DocuSeal submission number or name, not a link.');
  if (i.status === 'waived' && !i.note?.trim()) throw invalid('Say why this document is not needed.');
  if (i.status === 'signed' && !i.providerRef) throw invalid('Record the DocuSeal submission reference you verified.');
  return tx(ctx.db, async (c) => {
    const owner = await requireOwnerStepUp(ctx, c, `team.document.${i.status}`);
    const d = await one<{ id: string; membership_id: string; status: string }>(c, `select id, membership_id, status from ops.team_documents where id=$1 and organization_id=$2 for update`, [documentId, owner.organizationId]);
    if (!d) throw notFound('document');
    await c.query(`update ops.team_documents set status=$2, provider_ref=coalesce($3, provider_ref), note=$4, updated_by=$5, updated_at=now() where id=$1`, [d.id, i.status, i.providerRef, i.note, owner.id]);
    await audit(c, ctx, { action: `team.document.${i.status}`, subjectType: 'team_document', subjectId: d.id, outcome: 'succeeded', metadata: { from: d.status, membership_id: d.membership_id } });
    return { ok: true };
  });
}

/** Called inside claimInvitation: copies the invitation's track and
 *  paperwork into a fresh onboarding row. */
export async function startFromInvitation(c: Queryable, orgId: string, membershipId: string, track: Track | null, paperwork: string[]) {
  await c.query(`insert into ops.team_onboarding (organization_id, membership_id, stage, track) values ($1,$2,'paperwork',$3) on conflict (organization_id, membership_id) do nothing`, [orgId, membershipId, track]);
  for (const k of paperwork) {
    if (!(DOC_KINDS as readonly string[]).includes(k)) continue;
    await c.query(`insert into ops.team_documents (organization_id, membership_id, kind, title) values ($1,$2,$3,$4) on conflict do nothing`, [orgId, membershipId, k, DOC_TITLES[k as (typeof DOC_KINDS)[number]]]);
  }
}
