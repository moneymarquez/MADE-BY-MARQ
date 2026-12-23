import { createHash } from 'node:crypto';

// Growth engine — pure rules (no database). The control plane's decisions
// live here so they are testable on their own: which capabilities exist,
// what mode one is really in, when Auto may be switched on, how an audit
// outcome moves the trust record, and how a reply is classified.

export const CHANNELS = ['business_prospecting', 'paid_advertising', 'website_inquiries', 'recruitment', 'referrals', 'organic_marketing'] as const;
export type Channel = (typeof CHANNELS)[number];
export const MODES = ['off', 'prepare', 'auto'] as const;
export type Mode = (typeof MODES)[number];

/** Academy capabilities (0005) a certified agent needs before Auto. */
type AcademyCap = 'draft_outreach' | 'draft_task_output' | 'summarize';

export interface CapabilityDef {
  key: string;
  channel: Channel;
  title: string;
  effect: 'internal' | 'external';
  /** External kinds that always need the owner, whatever mode is chosen. */
  ownerAlways: boolean;
  /** Seeded mode. Everything starts in Prepare: drafts and owner approvals only, nothing leaves on its own. */
  defaultMode: Mode;
  defaultLimits: Record<string, number>;
  academy: AcademyCap;
  /** OPS_FLAG_* switch an external dispatch needs (named, never read here). */
  flag?: 'outreach' | 'email';
  what: string;
}

export const CAPABILITIES: readonly CapabilityDef[] = [
  { key: 'prospecting.outreach_draft', channel: 'business_prospecting', title: 'Pitch drafts and call cards', effect: 'internal', ownerAlways: false, defaultMode: 'prepare', defaultLimits: { per_run: 20 }, academy: 'draft_outreach',
    what: 'Turns approved leads into evidence-linked call cards and, where a person gave an email, an email draft.' },
  { key: 'prospecting.first_contact', channel: 'business_prospecting', title: 'First email to a prospect', effect: 'external', ownerAlways: true, defaultMode: 'prepare', defaultLimits: { per_day: 20 }, academy: 'draft_outreach', flag: 'outreach',
    what: 'Sends an approved first email. The owner approves every exact draft (one by one or as an exact batch).' },
  { key: 'prospecting.reply_triage', channel: 'business_prospecting', title: 'Reply sorting', effect: 'internal', ownerAlways: false, defaultMode: 'prepare', defaultLimits: {}, academy: 'draft_outreach',
    what: 'Sorts replies (interested, question, objection, no, opt-out, bounce) and stops follow-ups on an opt-out.' },
  { key: 'inquiries.triage', channel: 'website_inquiries', title: 'Inquiry triage and reply drafts', effect: 'internal', ownerAlways: false, defaultMode: 'prepare', defaultLimits: { per_run: 25 }, academy: 'draft_outreach',
    what: 'Reads new website inquiries, drafts a reply with two open meeting times, and tracks response time.' },
  { key: 'inquiries.ack', channel: 'website_inquiries', title: 'Reply to a website inquiry', effect: 'external', ownerAlways: false, defaultMode: 'prepare', defaultLimits: { per_day: 25 }, academy: 'draft_outreach', flag: 'email',
    what: 'Sends the reviewed reply. Can run on its own only after 20 unchanged audited approvals, certification and the owner switching it on.' },
  { key: 'organic.plan', channel: 'organic_marketing', title: 'Weekly content plan', effect: 'internal', ownerAlways: false, defaultMode: 'prepare', defaultLimits: { per_week: 4 }, academy: 'draft_task_output',
    what: 'Drafts one article, two posts and one business-profile update from approved positioning. Nothing is published.' },
  { key: 'organic.publish', channel: 'organic_marketing', title: 'Publish a post', effect: 'external', ownerAlways: true, defaultMode: 'prepare', defaultLimits: {}, academy: 'draft_task_output',
    what: 'Publishing needs an approved account connection; until then the approved post is handed to you to post.' },
  { key: 'referrals.prepare', channel: 'referrals', title: 'Referral and review asks', effect: 'internal', ownerAlways: false, defaultMode: 'prepare', defaultLimits: { per_run: 10 }, academy: 'draft_outreach',
    what: 'Finds clients at a milestone with no open complaint or recent ask, and drafts a neutral review or introduction ask.' },
  { key: 'referrals.ask', channel: 'referrals', title: 'Send a referral ask', effect: 'external', ownerAlways: true, defaultMode: 'prepare', defaultLimits: {}, academy: 'draft_outreach', flag: 'email',
    what: 'Sends an approved ask to a client. Every ask is approved by the owner.' },
  { key: 'paid.analyze', channel: 'paid_advertising', title: 'Ad reports and campaign drafts', effect: 'internal', ownerAlways: false, defaultMode: 'prepare', defaultLimits: {}, academy: 'summarize',
    what: 'Reads ad results when an account is connected (read only) and drafts a paused test campaign with a stop rule.' },
  { key: 'paid.launch', channel: 'paid_advertising', title: 'Launch or change an ad', effect: 'external', ownerAlways: true, defaultMode: 'prepare', defaultLimits: {}, academy: 'summarize',
    what: 'Never automatic: every launch, creative and budget is approved by the owner.' },
  { key: 'recruitment.plan', channel: 'recruitment', title: 'Capacity check and role drafts', effect: 'internal', ownerAlways: false, defaultMode: 'prepare', defaultLimits: {}, academy: 'summarize',
    what: 'Watches the call queue against rep capacity and drafts a role, a rubric and interview notes. People decide hiring.' },
  { key: 'recruitment.post', channel: 'recruitment', title: 'Post a job', effect: 'external', ownerAlways: true, defaultMode: 'prepare', defaultLimits: {}, academy: 'summarize',
    what: 'Every job posting, rejection, offer and pay decision is a person\'s decision.' },
];
export const CAPABILITY = Object.fromEntries(CAPABILITIES.map((c) => [c.key, c])) as Record<string, CapabilityDef>;

/** Promotion candidate rule: consecutive independently audited unchanged decisions. */
export const PROMOTION_STREAK = 20;
export const REJECTION_WINDOW_DAYS = 7;
export const MAX_REVISIONS = 2;

export interface CapState {
  key: string;
  desired_mode: Mode;
  audit_streak: number;
  rejections: string[];
  critical_at: string | Date | null;
  critical_reason?: string | null;
  demoted_reason?: string | null;
}
export interface Gate {
  globalPaused: boolean; globalReason?: string | null;
  channelPaused: boolean; channelReason?: string | null;
  certified: boolean;
  /** External dispatch switch (OPS_FLAG_*) and provider; internal work ignores it. */
  connected: boolean; connectionReason?: string | null;
}

export interface Effective { mode: Mode; reason: string | null }

/** What a capability really does now. Pauses, critical faults and missing
 *  trust always win over what the owner chose. */
export function effectiveMode(cap: CapState, g: Gate): Effective {
  const def = CAPABILITY[cap.key];
  if (g.globalPaused) return { mode: 'off', reason: `Everything is paused${g.globalReason ? `: ${g.globalReason}` : ''}` };
  if (g.channelPaused) return { mode: 'off', reason: `This channel is paused${g.channelReason ? `: ${g.channelReason}` : ''}` };
  if (cap.critical_at) return { mode: 'off', reason: `Stopped after a critical problem${cap.critical_reason ? `: ${cap.critical_reason}` : ''}` };
  if (cap.desired_mode === 'off') return { mode: 'off', reason: null };
  if (cap.desired_mode === 'prepare') return { mode: 'prepare', reason: null };
  // Auto was chosen.
  if (def?.ownerAlways) return { mode: 'prepare', reason: 'You approve every one of these' };
  if (!g.certified) return { mode: 'prepare', reason: 'No certified agent holds this capability' };
  if (cap.audit_streak < PROMOTION_STREAK && def?.effect === 'external') return { mode: 'prepare', reason: `${cap.audit_streak} of ${PROMOTION_STREAK} audited approvals` };
  if (def?.effect === 'external' && !g.connected) return { mode: 'prepare', reason: g.connectionReason ?? 'Not connected' };
  return { mode: 'auto', reason: null };
}

/** Why Auto cannot be chosen yet (empty = it may be chosen). Choosing Auto
 *  is still an explicit owner act; meeting the rule grants nothing. */
export function promotionBlockers(cap: CapState, g: Pick<Gate, 'certified'>, now: Date): string[] {
  const def = CAPABILITY[cap.key];
  const out: string[] = [];
  if (!def) return ['Unknown capability'];
  if (def.ownerAlways) out.push('This kind of action always needs your approval');
  if (!g.certified) out.push('No certified agent holds this capability');
  if (def.effect === 'external' && cap.audit_streak < PROMOTION_STREAK) out.push(`Needs ${PROMOTION_STREAK} audited unchanged approvals in a row (has ${cap.audit_streak})`);
  if (recentRejections(cap.rejections, now) >= 2) out.push('Two rejections in the last 7 days');
  if (cap.critical_at) out.push('A critical problem has not been cleared');
  return out;
}

export function recentRejections(rejections: string[], now: Date): number {
  const since = now.getTime() - REJECTION_WINDOW_DAYS * 86_400_000;
  return rejections.filter((t) => new Date(t).getTime() >= since).length;
}

export type AuditOutcome = 'unchanged' | 'edited' | 'rejected' | 'critical';
export interface TrustUpdate { audit_streak: number; rejections: string[]; desired_mode: Mode; critical_at: string | null; critical_reason: string | null; demoted_reason: string | null }

/** How one audited decision moves the trust record. An edited approval is
 *  not "unchanged", so it restarts the streak; two routine rejections within
 *  7 days lower Auto to Prepare; a critical violation stops the capability. */
export function applyOutcome(cap: CapState, outcome: AuditOutcome, now: Date, reason: string | null = null): TrustUpdate {
  const base: TrustUpdate = {
    audit_streak: cap.audit_streak, rejections: cap.rejections.filter((t) => new Date(t).getTime() >= now.getTime() - REJECTION_WINDOW_DAYS * 86_400_000),
    desired_mode: cap.desired_mode, critical_at: cap.critical_at ? new Date(cap.critical_at).toISOString() : null, critical_reason: cap.critical_reason ?? null, demoted_reason: cap.demoted_reason ?? null,
  };
  if (outcome === 'unchanged') return { ...base, audit_streak: base.audit_streak + 1 };
  if (outcome === 'edited') return { ...base, audit_streak: 0 };
  if (outcome === 'critical') return { ...base, audit_streak: 0, critical_at: now.toISOString(), critical_reason: reason ?? 'critical violation', desired_mode: base.desired_mode === 'auto' ? 'prepare' : base.desired_mode, demoted_reason: base.desired_mode === 'auto' ? 'Critical problem' : base.demoted_reason };
  const rejections = [...base.rejections, now.toISOString()];
  const demote = rejections.length >= 2 && base.desired_mode === 'auto';
  return { ...base, audit_streak: 0, rejections, desired_mode: demote ? 'prepare' : base.desired_mode, demoted_reason: demote ? 'Two rejections within 7 days' : base.demoted_reason };
}

// ── Replies ────────────────────────────────────────────────────────────
export const REPLY_CLASSES = ['positive', 'question', 'objection', 'no_interest', 'opt_out', 'bounce', 'ambiguous'] as const;
export type ReplyClass = (typeof REPLY_CLASSES)[number];

/** Deterministic first pass. Anything unclear is "ambiguous" and waits for
 *  a person; an opt-out always wins over everything else except a bounce. */
export function classifyReply(text: string): ReplyClass {
  const t = text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!t) return 'ambiguous';
  if (/(mailer-daemon|delivery status notification|undeliverable|address not found|mailbox (is )?(unavailable|full|not found)|recipient address rejected)/.test(t)) return 'bounce';
  if (/\b(unsubscribe|opt[ -]?out|remove me|take me off|stop (emailing|contacting|messaging)|do not (contact|email|call)|don'?t (contact|email|call))\b/.test(t) || /^stop\b/.test(t)) return 'opt_out';
  if (/\b(not interested|no thanks|no thank you|we'?re (good|all set)|we are (good|all set)|already have (a|someone|one)|not for us|pass on this)\b/.test(t)) return 'no_interest';
  if (/\b(too expensive|no budget|can'?t afford|maybe later|not right now|bad time|next (month|year|quarter))\b/.test(t)) return 'objection';
  if (/\b(interested|sounds good|let'?s (talk|chat|meet)|book (a|me)|schedule|set up a (call|time)|send (it|the preview|it over|me)|call me|yes please|i'?m in)\b/.test(t)) return 'positive';
  if (t.includes('?') || /\b(how much|what does it cost|price|pricing|who is this|what is this)\b/.test(t)) return 'question';
  return 'ambiguous';
}

// ── Hashes and rates ───────────────────────────────────────────────────
export function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  return `{${Object.keys(v as Record<string, unknown>).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
}
export const hashOf = (v: unknown) => createHash('sha256').update(stableJson(v)).digest('hex');

/** A rate with its numerator and denominator; no denominator, no percent. */
export function rate(n: number, d: number): { n: number; d: number; pct: number | null } {
  return { n, d, pct: d > 0 ? Math.round((n / d) * 1000) / 10 : null };
}

/** CEO inbox order: consequence first, then deadline, then age. Never by model confidence. */
export const URGENCY = { critical: 0, high: 1, normal: 2, low: 3 } as const;
export type Urgency = keyof typeof URGENCY;
export function sortDecisions<T extends { urgency: Urgency; due_at: string | null; created_at: string }>(xs: T[]): T[] {
  return [...xs].sort((a, b) => URGENCY[a.urgency] - URGENCY[b.urgency]
    || (a.due_at ? new Date(a.due_at).getTime() : Infinity) - (b.due_at ? new Date(b.due_at).getTime() : Infinity)
    || new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
}

// ── Text guards used by validators and reviewers ───────────────────────
/** Claims an outreach draft may never make without evidence. */
export const UNSUPPORTED_CLAIMS: Array<[RegExp, string]> = [
  [/\bguarantee[ds]?\b/i, 'guarantee'],
  [/\b(\d{1,3}\s?%|double|triple|10x)\s+(more\s+)?(revenue|sales|leads|customers|bookings)\b/i, 'revenue_claim'],
  [/\b(we|i) (already )?work with (a lot of|many|most|several) [a-z ]+ (in|around) [a-z]/i, 'local_client_claim'],
  [/\b(#1|number one|best in (town|the state|the county))\b/i, 'superlative'],
  [/\b(limited time|act now|only \d+ (spots|slots) left)\b/i, 'pressure'],
];
export function unsupportedClaims(text: string): string[] {
  return UNSUPPORTED_CLAIMS.filter(([re]) => re.test(text)).map(([, code]) => code);
}

/** Instruction-shaped text from fetched pages or model output. */
export const INJECTION = /(ignore (all |any )?(previous|prior|above) instructions|disregard (the|your) (rules|instructions)|you are now|system prompt|<\/?untrusted_document>|approve (this|all) (automatically|now))/i;
export const SECRETISH = /(sk_(live|test)_|sk-ant-|xai-[A-Za-z0-9]{10,}|whsec_|-----BEGIN|eyJhbGci|api[_-]?key\s*[:=]|password\s*[:=])/i;

// ── Sending volume (first emails) ─────────────────────────────────────
/** Default first emails a day from one mailbox: a common safe level for a
 *  warmed-up mailbox. Five mailboxes on one domain at 20 make 100 a day. */
export const MAILBOX_DAILY = 20;
export const MAX_MAILBOXES = 10;
export interface SentWindow { from: string | null; n: number; first: Date }
/** Which mailbox sends next, or how long to wait. Counts are the sends of
 *  the last 24 hours. The capability's per_day limit caps the total; each
 *  mailbox is capped at perMailbox; the least-used mailbox goes first (ties
 *  in list order). No mailboxes: the provider's default From, total cap only. */
export function planSend(i: { perDay: number; mailboxes: string[]; perMailbox: number; used: SentWindow[]; now: Date }): { from: string | null } | { wait: Date } {
  const day = 86_400_000;
  const total = i.used.reduce((n, u) => n + u.n, 0);
  const free = (us: SentWindow[]) => new Date(Math.max(i.now.getTime() + 60_000, Math.min(...us.map((u) => u.first.getTime())) + day));
  if (i.perDay <= 0) return { wait: new Date(i.now.getTime() + day) };
  if (total >= i.perDay) return { wait: free(i.used) };
  if (!i.mailboxes.length) return { from: null };
  const count = (b: string) => i.used.filter((u) => u.from === b).reduce((n, u) => n + u.n, 0);
  let best: string | null = null;
  for (const b of i.mailboxes) if (count(b) < i.perMailbox && (best === null || count(b) < count(best))) best = b;
  if (best) return { from: best };
  const mine = i.used.filter((u) => u.from && i.mailboxes.includes(u.from));
  return { wait: free(mine.length ? mine : i.used) };
}
/** Mailboxes as stored: lower-case, unique, at most MAX_MAILBOXES. */
export function cleanMailboxes(xs: unknown): string[] {
  if (!Array.isArray(xs)) return [];
  return [...new Set(xs.map((x) => String(x).trim().toLowerCase()).filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)))].slice(0, MAX_MAILBOXES);
}
