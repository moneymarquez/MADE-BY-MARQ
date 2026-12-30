import type { Ctx } from '../context';
import { many } from '../db';
import { holdAiSpend, isPaid } from '../ai-budget';
import { localClaimFound } from '../lie-pitch-prep';
import { ModelSpendError, type GatewayDocument } from '../model-gateway';

// Real AI for the first sales workflow: lead research and outreach
// preparation. For one approved lead it reads the evidence already on
// record (findings with their sources, the website checks) and writes a
// short research brief, a personalised reason to call, a discovery
// question and, when the person gave us their email, an email draft.
//
// Rules it works under:
// - Only the cheaper routine model, at low effort, inside the
//   organization's AI ceiling (reserved before the call, settled after).
// - Every claim must cite one of the findings it was given; an unknown
//   evidence id, a claim about local clients, or output that isn't the
//   requested JSON discards the whole draft (its cost is still recorded).
// - It never writes, changes or replaces the pitch: the call card's opener
//   still comes from the saved pitch, untouched.
// - It writes drafts only. They go through the same review and owner
//   approval as every other draft; nothing is sent.
// With AI off, no key, no ceiling or no room left, the deterministic
// template is used and the reason is kept on the draft.

export interface LeadFacts {
  opportunityId: string; businessId: string; name: string; industry: string | null; town: string | null; website: string | null;
  whyCall: string | null; bestQuestion: string | null; offer: string | null; contactName: string | null; hasEmail: boolean;
  findings: Array<{ id: string; observed: string; customer_task: string; source_url: string | null; basis: string }>;
}
export interface AiDraft {
  summary: string; why_call: string; best_question: string;
  email: { subject: string; body: string } | null;
  claims: Array<{ text: string; evidence_id: string }>;
}
export interface AiMeta { provider: string; model: string; cost_minor: number; input_tokens: number; output_tokens: number; price_verified: boolean; usage_estimated?: boolean }
export type WriteResult = { ok: true; draft: AiDraft; meta: AiMeta } | { ok: false; reason: string; meta?: AiMeta };

export const WRITER_SOP = [
  'You are the Lead Research and Outreach Specialist for Made by Marquez, a small studio that builds websites, booking, local SEO and simple automations for local businesses.',
  'From the evidence documents only, write: a research brief for the caller, the single best reason to call, one open discovery question, and (only when asked) a short, plain email.',
  'Hard rules: state only what a document shows, and cite its ref for every claim. Never guess revenue, size, owners, reviews or anything not in the documents. A missing website in one directory is not proof the business has no website: say what the source shows. Never claim existing clients, local clients or past results. No pressure, no fake urgency, no prices. Do not write a pitch or an opener: the caller uses their own.',
  'Reply with one JSON object and nothing else inside the draft: {"summary": string (max 600 chars), "why_call": string (max 300), "best_question": string (max 200), "email_subject": string or null (max 90), "email_body": string or null (max 1200, no signature, no footer), "claims": [{"text": string, "evidence_id": string}]}.',
].join('\n');

export const WRITER_MAX_OUTPUT = 4000;

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Parse and check the model's JSON. Pure (exported for tests). */
export function checkDraft(output: string, facts: LeadFacts): AiDraft | string {
  const a = output.indexOf('{'), b = output.lastIndexOf('}');
  if (a < 0 || b <= a) return 'The model did not return the requested JSON.';
  let j: Record<string, unknown>;
  try { j = JSON.parse(output.slice(a, b + 1)); } catch { return 'The model returned JSON that does not parse.'; }
  const summary = str(j.summary, 600), why = str(j.why_call, 300), q = str(j.best_question, 200);
  if (!summary || !why || !q) return 'The model left out the summary, the reason to call or the question.';
  const ids = new Set(facts.findings.map((f) => f.id));
  const claims: AiDraft['claims'] = [];
  for (const c of Array.isArray(j.claims) ? j.claims : []) {
    const text = str((c as { text?: unknown })?.text, 300), id = str((c as { evidence_id?: unknown })?.evidence_id, 80);
    if (!text || !id) continue;
    if (!ids.has(id)) return `A claim cites evidence that was not provided (${id}).`;
    claims.push({ text, evidence_id: id });
  }
  if (facts.findings.length && !claims.length) return 'The model made no claim tied to the evidence.';
  const subject = facts.hasEmail ? str(j.email_subject, 90) : null;
  const body = facts.hasEmail ? str(j.email_body, 1200) : null;
  const draft: AiDraft = { summary, why_call: why, best_question: q, email: subject && body ? { subject, body } : null, claims };
  const all = [summary, why, q, subject ?? '', body ?? '', ...claims.map((c) => c.text)].join('\n');
  const local = localClaimFound(all);
  if (local) return `The draft claims local clients ("${local}"), which we never claim.`;
  const allowed = new Set([facts.website, ...facts.findings.map((f) => f.source_url)].filter((u): u is string => !!u).map((u) => u.replace(/\/+$/, '').toLowerCase()));
  for (const u of all.match(/https?:\/\/[^\s)"'>]+/gi) ?? []) {
    if (!allowed.has(u.replace(/[.,;:]+$/, '').replace(/\/+$/, '').toLowerCase())) return `The draft links to ${u}, which is not in the evidence.`;
  }
  return draft;
}

export function documentsFor(facts: LeadFacts, checks: Array<{ check_key: string; state: string; detail: unknown }>): GatewayDocument[] {
  const docs: GatewayDocument[] = [{
    ref: `lead:${facts.opportunityId}`, kind: 'lead', title: facts.name,
    text: JSON.stringify({ business: facts.name, industry: facts.industry, town: facts.town, website: facts.website, recommended_offer: facts.offer, contact_first_name: facts.contactName?.split(/\s+/)[0] ?? null, rule_based_reason_to_call: facts.whyCall, rule_based_question: facts.bestQuestion }),
  }];
  for (const f of facts.findings) docs.push({ ref: f.id, kind: 'finding', title: f.customer_task, text: JSON.stringify({ observed: f.observed, source: f.source_url, basis: f.basis }) });
  if (checks.length) docs.push({ ref: `checks:${facts.businessId}`, kind: 'website_checks', title: 'Website checks', text: JSON.stringify(checks.slice(0, 12)) });
  return docs;
}

/** One lead → one AI research brief and drafts, or the reason it didn't run. */
export async function writeLead(ctx: Ctx, orgId: string, jobId: string, facts: LeadFacts): Promise<WriteResult> {
  const g = ctx.providers.routineModelGateway ?? ctx.providers.modelGateway;
  if (!isPaid(g)) return { ok: false, reason: 'AI is off, so the rule-based template was used.' };
  const checks = await many<{ check_key: string; state: string; detail: unknown }>(ctx.db,
    `select distinct on (check_key) check_key, state, detail from ops.lie_evidence where organization_id=$1 and business_id=$2 and kind='check' order by check_key, checked_at desc`, [orgId, facts.businessId]);
  const documents = documentsFor(facts, checks);
  const task = `Research brief and outreach preparation for ${facts.name}.${facts.hasEmail ? ' The person gave us their email address: also write the email.' : ' No email address: set email_subject and email_body to null.'}`;
  const req = { system: WRITER_SOP, task, documents, toolsAllowed: [], maxOutputTokens: WRITER_MAX_OUTPUT, effort: 'low' as const };
  const est = g.estimateMinor(req);
  if (est == null) return { ok: false, reason: `No price is recorded for ${g.model}, so AI was not used.` };
  const hold = await holdAiSpend(ctx, orgId, g, est, jobId);
  if ('refused' in hold) return { ok: false, reason: `${hold.refused}; the rule-based template was used.` };
  try {
    const out = await g.complete({ ...req, checkpoint: async () => {} });
    await hold.settle(out.costMinor);
    const meta: AiMeta = { provider: out.provider, model: out.model, cost_minor: out.costMinor, input_tokens: out.usage.inputTokens, output_tokens: out.usage.outputTokens, price_verified: out.priceVerified, ...(out.usageEstimated ? { usage_estimated: true } : {}) };
    const draft = checkDraft(out.output, facts);
    if (typeof draft === 'string') return { ok: false, reason: `${draft} The AI draft was discarded; the rule-based template was used.`, meta };
    return { ok: true, draft, meta };
  } catch (err) {
    if (err instanceof ModelSpendError) {
      await hold.settle(err.spent.costMinor);
      return { ok: false, reason: `${err.message} The rule-based template was used.`, meta: { provider: g.provider, model: err.spent.model, cost_minor: err.spent.costMinor, input_tokens: err.spent.usage.inputTokens, output_tokens: err.spent.usage.outputTokens, price_verified: err.spent.priceVerified } };
    }
    await hold.release();
    return { ok: false, reason: `The AI call failed (${(err as Error).message}); the rule-based template was used.` };
  }
}
