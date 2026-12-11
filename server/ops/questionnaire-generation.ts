import type { Queryable } from './db';
import { many, one, tx } from './db';
import type { Ctx } from './context';
import { audit } from './audit';
import { denied } from './errors';
import { contentHash } from './crypto';
import { onboardingQuestions, type Question } from './questionnaires';
import { excerpt, gatherEvidence, profileScope, tryAgent, type AgentAttempt, type Evidence, type EvidenceSet } from './onboarding-evidence';

// Tailored questionnaire generation from evidence (master brief §6,
// MB-6.4). Deterministic and rule-based: the same evidence always gives the
// same questionnaire. It
//   1. reads the profile's stored evidence (onboarding-evidence.ts);
//   2. derives signals (no website, online store, bookings, reviews...) from
//      that evidence by fixed keyword and record rules;
//   3. selects and orders question modules: the client onboarding set's
//      sections (left out only when the proposal's scope is known and
//      names no related service) plus tailored modules, each placed after
//      the section it extends;
//   4. writes a DRAFT questionnaire version (owner/manager review, then
//      publish through the existing publish route), and keeps the
//      provenance (which evidence produced which question) internally in
//      questionnaire_generations, never in the client-facing questions.
// The agent-assisted path runs only through runAgentTask and is refused in
// plain words when no certified agent is assigned; the rule-based result is
// used either way.

export interface Provenance { source: Evidence['source'] | 'rule'; ref: string; excerpt: string }
export interface ModulePick { key: string; title: string; kind: 'base' | 'tailored'; included: boolean; reason: string; questions: string[] }
export interface Generated { questions: Question[]; modules: ModulePick[]; provenance: Record<string, Provenance[]>; signals: Array<{ key: string; label: string; refs: string[] }>; inputsHash: string }

const NOT_SURE = 'Not sure';

/** Signals: each is a fixed rule over the evidence. */
const SIGNALS: Array<{ key: string; label: string; re?: RegExp; keys?: string[]; topics?: string[] }> = [
  { key: 'no_website', label: 'No website found or mentioned', re: /\b(no (web)?site|don'?t have a (web)?site|without a (web)?site|never had a (web)?site)\b/, keys: ['no_site'] },
  { key: 'has_website', label: 'A website exists', re: /\b(current (web)?site|existing (web)?site|our (web)?site|their (web)?site|redesign)\b/, keys: ['has_site'] },
  { key: 'online_store', label: 'Sells or wants to sell online', re: /\b(online (store|shop|sales|orders?)|e-?commerce|shopify|sell online|ship(ping)? (orders|products)|products? online)\b/ },
  { key: 'bookings', label: 'Appointments or bookings', re: /\b(book(ing|ings|ed)?|appointments?|reservations?|schedul(e|ing)|calendar)\b/ },
  { key: 'reviews', label: 'Reviews and reputation', re: /\b(reviews?|ratings?|reputation|testimonials?|yelp)\b/ },
  { key: 'search', label: 'Being found in search', re: /\b(seo|google (search|maps|business)|rank(ing)?|search results|found online|show up on google)\b/ },
  { key: 'ads', label: 'Paid advertising', re: /\b(ads|advertis\w*|boost(ed)? posts?|paid (social|search)|ppc|meta ads|google ads)\b/ },
  { key: 'social', label: 'Social media', re: /\b(instagram|facebook|tiktok|social media|socials?)\b/ },
  { key: 'operations', label: 'Manual work to automate', re: /\b(missed calls?|follow[- ]?ups?|spreadsheets?|by hand|manual(ly)?|paperwork|receptionist|phone calls?|invoic\w*|reminders?)\b/ },
  { key: 'brand', label: 'Brand and visual identity', re: /\b(logo|brand(ing)?|colou?rs?|fonts?|rebrand|style)\b/ },
  { key: 'locations', label: 'More than one location', re: /\b(locations|second (location|store|shop)|branches|multiple (sites|stores|shops))\b/ },
  { key: 'regulated', label: 'Licensed or regulated work', re: /\b(dental|dentist|clinic|medical|therap\w*|legal|law firm|attorney|contractor|electric\w*|plumb\w*|childcare|pharma\w*|insurance|financ\w*|food|restaurant|alcohol|cannabis)\b/ },
  { key: 'liked', label: 'Things the client liked', topics: ['liked'] },
  { key: 'goal', label: 'Goals the client named', topics: ['goal'] },
  { key: 'concern', label: 'Concerns the client raised', topics: ['concern'] },
  { key: 'finding', label: 'Research findings to confirm' },
];

export function signalsOf(set: EvidenceSet): Map<string, Evidence[]> {
  const out = new Map<string, Evidence[]>();
  const add = (k: string, e: Evidence) => { const l = out.get(k) ?? []; if (!l.includes(e)) l.push(e); out.set(k, l); };
  for (const e of set.evidence) {
    if (e.source === 'questionnaire') continue; // answers come after the questionnaire
    const text = e.text.toLowerCase();
    for (const s of SIGNALS) {
      if (s.topics && e.topic && s.topics.includes(e.topic) && e.source !== 'lie_finding') add(s.key, e);
      if (s.keys && e.key && s.keys.includes(e.key)) add(s.key, e);
      if (s.re && s.re.test(text)) add(s.key, e);
    }
    if (e.source === 'lie_finding') add('finding', e);
  }
  // A site on record beats a "no website" mention only when both exist: keep both, the question asks.
  return out;
}

/** Base modules: the client onboarding set's sections, with the
 *  departments whose services make each one needed. */
const BASE_RULES: Record<string, { departments: string[] | 'always'; why: string }> = {
  'About the business': { departments: 'always', why: 'Identity and ownership (business plan).' },
  'The vision': { departments: 'always', why: 'Objectives and success measures.' },
  'What makes you different': { departments: 'always', why: 'Market and competitors.' },
  Customers: { departments: 'always', why: 'Customers and conversion.' },
  'The numbers': { departments: 'always', why: 'Offers and economics (actual baselines).' },
  'Marketing today': { departments: ['marketing', 'seo'], why: 'Marketing or SEO services are in scope.' },
  'Repeat business': { departments: ['marketing', 'automation'], why: 'Marketing or automation services are in scope.' },
  'The bottleneck': { departments: 'always', why: 'Bottlenecks drive the service strategy.' },
  'Brand and design': { departments: ['design'], why: 'Design services are in scope.' },
  Contact: { departments: 'always', why: 'How to reach the client.' },
};

type Tailored = { key: string; title: string; anchor: string; signal: string; departments: string[]; questions: (ev: Evidence[]) => Question[] };
const choice = (key: string, prompt: string, options: string[], help?: string): Question => ({ key, prompt, type: 'choice', options: [...options, NOT_SURE], ...(help ? { help } : {}) });
const long = (key: string, prompt: string, help?: string): Question => ({ key, prompt, type: 'long', ...(help ? { help } : {}) });

const TAILORED: Tailored[] = [
  { key: 'website', title: 'Your website', anchor: 'About the business', signal: 'has_website', departments: ['design', 'backend', 'seo'], questions: () => [
    long('tWebsiteLikes', 'What do you like and dislike about your current website?'),
    choice('tWebsiteAccess', 'Who can log in to change your website today?', ['Me', 'Someone on my team', 'An outside developer or agency', 'Nobody we can reach']),
  ] },
  { key: 'no_website', title: 'Getting online', anchor: 'About the business', signal: 'no_website', departments: ['design', 'backend'], questions: () => [
    choice('tWebsiteNone', 'Is there any website or online page for the business today, even an old one?', ['No, nothing', 'Only social media pages', 'An old site we no longer use', 'A listing on another site']),
    long('tWebsiteFirst', 'What is the first thing a new customer should be able to do on your website?'),
  ] },
  { key: 'locations', title: 'Locations', anchor: 'About the business', signal: 'locations', departments: [], questions: () => [
    long('tLocations', 'How many locations do you run, and which one should we focus on first?'),
  ] },
  { key: 'compliance', title: 'Licenses and rules', anchor: 'About the business', signal: 'regulated', departments: [], questions: () => [
    choice('tLicenses', 'Does your work need licenses, permits or certifications that customers should see?', ['Yes, and they are current', 'Yes, but some need renewing', 'No']),
  ] },
  { key: 'goals', title: 'Your goals', anchor: 'The vision', signal: 'goal', departments: [], questions: () => [
    long('tGoalFirst', 'Of the goals we talked about, which one matters most in the next 90 days, and how would you measure it?'),
  ] },
  { key: 'liked', title: 'What you liked', anchor: 'The vision', signal: 'liked', departments: [], questions: () => [
    long('tLikedWhy', 'In our chat you mentioned examples you liked. Share links if you have them, and tell us what appeals to you about each.'),
  ] },
  { key: 'bookings', title: 'Bookings', anchor: 'Customers', signal: 'bookings', departments: ['automation', 'backend'], questions: () => [
    choice('tBookingHow', 'How do customers book with you today?', ['Phone call', 'Text or direct message', 'An online booking tool', 'Walk-in only']),
    choice('tBookingMissed', 'Roughly how many calls or booking requests go unanswered in a normal week?', ['None', '1 to 5', '6 to 20', 'More than 20']),
  ] },
  { key: 'online_store', title: 'Selling online', anchor: 'The numbers', signal: 'online_store', departments: ['backend'], questions: () => [
    long('tStoreProducts', 'Which products do you most want to sell online first, and roughly how many are there?'),
    choice('tStorePayments', 'How do you take payments today?', ['Card reader in person', 'Online checkout', 'Invoices or bank transfer', 'Cash only']),
  ] },
  { key: 'social', title: 'Social media', anchor: 'Marketing today', signal: 'social', departments: ['marketing'], questions: () => [
    long('tSocialAccounts', 'Which social media accounts does the business have, and which one brings you the most customers?'),
  ] },
  { key: 'ads', title: 'Advertising', anchor: 'Marketing today', signal: 'ads', departments: ['marketing'], questions: () => [
    choice('tAdsBudget', 'If ads made sense, what monthly amount would you be comfortable testing?', ['Nothing for now', 'Under $300', '$300 to $1,000', 'More than $1,000']),
  ] },
  { key: 'search', title: 'Being found on Google', anchor: 'Marketing today', signal: 'search', departments: ['seo'], questions: () => [
    long('tSearchTerms', 'What would a new customer type into Google to find a business like yours?'),
    choice('tSearchProfile', 'Do you have a Google Business Profile you can log in to?', ['Yes, and I can log in', 'Yes, but I cannot log in', 'No']),
  ] },
  { key: 'reviews', title: 'Reviews', anchor: 'Marketing today', signal: 'reviews', departments: ['seo', 'marketing'], questions: () => [
    choice('tReviewsAsk', 'Do you ask happy customers for a review today?', ['Yes, every time', 'Sometimes', 'Never']),
  ] },
  { key: 'operations', title: 'Time-consuming work', anchor: 'The bottleneck', signal: 'operations', departments: ['automation', 'backend'], questions: () => [
    long('tOpsRepeat', 'Which tasks do you repeat by hand every week (calls, reminders, invoices, follow-ups), and roughly how long do they take?'),
  ] },
  { key: 'findings', title: 'What we noticed', anchor: 'The bottleneck', signal: 'finding', departments: [], questions: (ev) => ev.slice(0, 3).map((e, i) => long(`tFinding${i + 1}`, `When customers try to ${excerpt(e.topic ?? 'reach you', 100).replace(/\.$/, '')}, what usually happens today?`)) },
  { key: 'concerns', title: 'Concerns', anchor: 'The bottleneck', signal: 'concern', departments: [], questions: () => [
    long('tConcern', 'You raised a concern when we spoke. What would need to be true for you to feel confident going ahead?'),
  ] },
  { key: 'brand', title: 'Brand details', anchor: 'Brand and design', signal: 'brand', departments: ['design'], questions: () => [
    long('tBrandKeep', 'Which parts of your current look (logo, colors, fonts) must stay, and which are you happy to change?'),
  ] },
];

const prov = (e: Evidence): Provenance => ({ source: e.source, ref: e.ref, excerpt: excerpt(e.text) });

/** Pure: the tailored questionnaire for an evidence set. */
export function generate(set: EvidenceSet): Generated {
  const base = onboardingQuestions();
  const sig = signalsOf(set);
  const depts = new Set(set.services.map((s) => s.department).filter(Boolean) as string[]);
  const proposalRef = set.proposal ? [{ source: 'proposal' as const, ref: `proposal:v${set.proposal.version}`, excerpt: excerpt(set.services.map((s) => `${s.code} ${s.name}`).join(', ')) }] : [];
  const sections = [...new Set(base.map((q) => q.category ?? 'Other'))];
  const provenance: Record<string, Provenance[]> = {};
  const modules: ModulePick[] = [];
  const questions: Question[] = [];
  const tailoredFor = (anchor: string) => TAILORED
    .filter((t) => t.anchor === anchor && (sig.get(t.signal)?.length ?? 0) > 0)
    .sort((a, b) => (sig.get(b.signal)!.length - sig.get(a.signal)!.length) || a.key.localeCompare(b.key));
  for (const section of sections) {
    const rule = BASE_RULES[section] ?? { departments: 'always', why: 'Part of the client onboarding set.' };
    const qs = base.filter((q) => (q.category ?? 'Other') === section);
    const needed = rule.departments === 'always' || !set.scopeKnown || rule.departments.some((d) => depts.has(d));
    const reason = rule.departments === 'always' ? rule.why
      : needed ? (set.scopeKnown ? rule.why : 'The proposal scope is not known yet, so it is asked.')
        : `Left out: the proposal names no ${rule.departments.join(' or ')} service.`;
    if (section === 'Contact') continue; // always last
    modules.push({ key: `base:${section}`, title: section, kind: 'base', included: needed, reason, questions: needed ? qs.map((q) => q.key) : [] });
    if (needed) for (const q of qs) { questions.push(q); provenance[q.key] = [{ source: 'rule', ref: `module:${section}`, excerpt: reason }, ...(rule.departments === 'always' ? [] : proposalRef)]; }
    for (const t of tailoredFor(section)) {
      const ev = sig.get(t.signal)!;
      const qs2 = t.questions(ev).filter((q) => !questions.some((x) => x.key === q.key));
      const label = SIGNALS.find((s) => s.key === t.signal)!.label;
      const inScope = t.departments.filter((d) => depts.has(d));
      const why = `${label} (${ev.length} piece${ev.length === 1 ? '' : 's'} of evidence)${inScope.length ? `; ${inScope.join(', ')} in scope` : ''}.`;
      modules.push({ key: `tailored:${t.key}`, title: t.title, kind: 'tailored', included: true, reason: why, questions: qs2.map((q) => q.key) });
      qs2.forEach((q, i) => {
        questions.push({ ...q, category: t.title });
        provenance[q.key] = t.key === 'findings' ? [prov(ev[i]!)] : ev.slice(0, 5).map(prov);
      });
    }
  }
  const contact = base.filter((q) => q.category === 'Contact');
  modules.push({ key: 'base:Contact', title: 'Contact', kind: 'base', included: true, reason: BASE_RULES.Contact.why, questions: contact.map((q) => q.key) });
  for (const q of contact) { questions.push(q); provenance[q.key] = [{ source: 'rule', ref: 'module:Contact', excerpt: BASE_RULES.Contact.why }]; }
  const signals = [...sig.entries()].map(([key, ev]) => ({ key, label: SIGNALS.find((s) => s.key === key)?.label ?? key, refs: ev.map((e) => e.ref) }));
  const inputsHash = contentHash({ evidence: set.evidence.filter((e) => e.source !== 'questionnaire').map((e) => [e.source, e.ref, e.text, e.topic ?? null, e.key ?? null]), services: set.services.map((s) => s.code) });
  return { questions, modules, provenance, signals, inputsHash };
}

export const templateKeyFor = (engagementId: string) => `tailored-${engagementId.replace(/-/g, '')}`;

/** Owner or manager: writes a DRAFT questionnaire version tailored to the
 *  profile from its evidence. Repeating with unchanged evidence returns
 *  the same draft. */
export async function generateQuestionnaire(ctx: Ctx, engagementId: string, i: { agent?: AgentAttempt | null } = {}) {
  const { e, m } = await profileScope(ctx, ctx.db, engagementId);
  if (m.role !== 'owner' && m.role !== 'manager') {
    await audit(ctx.db, ctx, { action: 'questionnaire.generate', subjectType: 'engagement', subjectId: engagementId, outcome: 'denied', metadata: { reason: 'role' } });
    throw denied('Only an owner or manager generates a questionnaire.');
  }
  const agent = await tryAgent(ctx, i.agent, 'questionnaire_generation', e.client_id);
  return tx(ctx.db, async (c) => {
    await c.query(`select id from ops.engagements where id=$1 for update`, [engagementId]);
    const set = await gatherEvidence(c, m.organizationId, engagementId, e.client_id);
    const g = generate(set);
    const path = agent.status === 'proposed' ? 'agent_assisted' : 'rule_based';
    const prior = await one<{ id: string; version_id: string; status: string; version: number }>(c,
      `select g.id, g.version_id, v.status, v.version from ops.questionnaire_generations g join ops.questionnaire_versions v on v.id=g.version_id
        where g.organization_id=$1 and g.engagement_id=$2 and g.inputs_hash=$3 and v.status <> 'retired' order by g.created_at desc limit 1`, [m.organizationId, engagementId, g.inputsHash]);
    if (prior && !agent.requested) return { generationId: prior.id, versionId: prior.version_id, version: prior.version, status: prior.status, replayed: true, path: 'rule_based', agent, questions: g.questions.length };
    const t = (await one<{ id: string }>(c, `insert into ops.questionnaire_templates (organization_id, key, name) values ($1,$2,$3)
       on conflict (organization_id, key) do update set name=excluded.name returning id`, [m.organizationId, templateKeyFor(engagementId), `Tailored for ${set.clientName}`.slice(0, 200)]))!;
    const n = (await one<{ n: number }>(c, `select coalesce(max(version),0)+1 n from ops.questionnaire_versions where template_id=$1`, [t.id]))!.n;
    const v = (await one<{ id: string }>(c, `insert into ops.questionnaire_versions (organization_id, template_id, version, questions, content_hash, source_ref) values ($1,$2,$3,$4,$5,$6) returning id`,
      [m.organizationId, t.id, n, JSON.stringify(g.questions), contentHash(g.questions), `generated ${path.replace('_', '-')} from evidence ${g.inputsHash.slice(0, 12)}`]))!;
    const gen = (await one<{ id: string }>(c, `insert into ops.questionnaire_generations (organization_id, client_id, engagement_id, version_id, path, inputs_hash, modules, provenance, signals, agent_result, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
    [m.organizationId, e.client_id, engagementId, v.id, path, g.inputsHash, JSON.stringify(g.modules), JSON.stringify(g.provenance), JSON.stringify(g.signals), agent.requested ? JSON.stringify(agent) : null, m.id]))!;
    await audit(c, ctx, { action: 'questionnaire.generate', subjectType: 'questionnaire_version', subjectId: v.id, outcome: 'succeeded', version: n, scope: { client_id: e.client_id, engagement_id: engagementId },
      metadata: { generation_id: gen.id, path, questions: g.questions.length, tailored: g.modules.filter((x) => x.kind === 'tailored').length, evidence: set.evidence.length, agent: agent.status } });
    return { generationId: gen.id, versionId: v.id, version: n, status: 'draft', replayed: false, path, agent, questions: g.questions.length };
  });
}

/** The profile's generations with their draft questions and provenance
 *  (internal: owner, manager and staff with access to the client). */
export async function listGenerations(ctx: Ctx, engagementId: string) {
  const { m } = await profileScope(ctx, ctx.db, engagementId);
  const rows = await many<Record<string, unknown>>(ctx.db, `select g.id, g.path, g.modules, g.provenance, g.signals, g.agent_result, g.created_at, coalesce(mm.display_name, mm.email) as created_by_name,
      v.id as version_id, v.version, v.status, v.questions, v.published_at
     from ops.questionnaire_generations g join ops.questionnaire_versions v on v.id=g.version_id left join ops.memberships mm on mm.id=g.created_by
    where g.organization_id=$1 and g.engagement_id=$2 order by g.created_at desc limit 10`, [m.organizationId, engagementId]);
  return { generations: rows, canGenerate: m.role === 'owner' || m.role === 'manager' };
}

/** For tests and the plan generator: the pure result for a profile. */
export async function previewGeneration(q: Queryable, orgId: string, engagementId: string, clientId: string) {
  return generate(await gatherEvidence(q, orgId, engagementId, clientId));
}

