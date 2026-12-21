import type { Ctx } from '../context';
import { one } from '../db';
import { requireRole } from '../authz';
import { invalid } from '../errors';
import { setChannel, setGlobalPause, settings } from './control';
import { decisions, digestOf, funnel } from './inbox';
import { CHANNELS, type Channel } from './model';
import { startJob } from './pipeline';

// Chief of Staff (brief §1 "Ask Chief of Staff"). A command bar, not a
// chatbot: the text is parsed into one typed intent, the intent is checked
// against the person's role, and only allowed internal work runs. Anything
// that needs the owner opens the exact review card; nothing said in chat is
// an approval. Every command and its result is recorded (ge_commands).

export type Intent =
  | { kind: 'today' } | { kind: 'digest' } | { kind: 'funnel' }
  | { kind: 'find_leads'; trade: string | null; place: string | null }
  | { kind: 'prepare_campaign'; trade: string | null; town: string | null; totalMinor: number | null; days: number | null }
  | { kind: 'run'; capability: string; channel: Channel }
  | { kind: 'pause'; scope: 'all' | Channel | null; reason: string }
  | { kind: 'launch' } | { kind: 'approve' } | { kind: 'unknown' };

const CHANNEL_WORDS: Array<[RegExp, Channel]> = [
  [/\b(prospect|prospecting|cold|call cards?|outreach)\b/, 'business_prospecting'], [/\b(ads?|advertising|campaigns?|paid)\b/, 'paid_advertising'],
  [/\b(inquir(y|ies)|website leads?|form)\b/, 'website_inquiries'], [/\b(recruit(ing|ment)?|hiring|hire|reps?)\b/, 'recruitment'],
  [/\breferrals?\b/, 'referrals'], [/\b(organic|content|posts?|social|seo)\b/, 'organic_marketing'],
];
const RUNS: Array<[RegExp, string, Channel]> = [
  [/\b(call cards?|prepare (the )?(leads|calls)|pitch drafts?)\b/, 'prospecting.outreach_draft', 'business_prospecting'],
  [/\b(repl(y|ies) to inquir|draft (the )?inquiry|answer (the )?inquir)/, 'inquiries.triage', 'website_inquiries'],
  [/\b(content plan|plan (the )?(content|posts|week)|weekly content)\b/, 'organic.plan', 'organic_marketing'],
  [/\b(referral|review) asks?\b/, 'referrals.prepare', 'referrals'],
  [/\b(capacity|do we need (a |more )?reps?)\b/, 'recruitment.plan', 'recruitment'],
];

/** Text → one typed intent. Pure. Ambiguity returns fields as null (the caller asks). */
export function parseCommand(text: string): Intent {
  const t = text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/^(yes|ok|okay|approve|approved|go|do it|send it|ship it)\b/.test(t) || /\bapprove (it|them|all|this|these)\b/.test(t)) return { kind: 'approve' };
  if (/\b(launch|turn on|start) (my |the )?ads?\b/.test(t) || /\blaunch (the )?campaign\b/.test(t)) return { kind: 'launch' };
  if (/\bpause\b|\bstop everything\b/.test(t)) {
    const all = /\b(everything|all|automations?|it all)\b/.test(t);
    const ch = CHANNEL_WORDS.find(([re]) => re.test(t))?.[1] ?? null;
    return { kind: 'pause', scope: all && !ch ? 'all' : ch, reason: text.trim().slice(0, 200) };
  }
  if (/\bwhat (do i|should i) (need to )?do\b|\bwhat needs me\b|\bmy decisions\b|\btoday\b/.test(t) && !/\bdid\b/.test(t)) return { kind: 'today' };
  if (/\bwhat (did|have) (you|the agents?|agents?) (do|done|finish|finished)\b|\bwhat .*finished\b|\bshow me what\b/.test(t)) return { kind: 'digest' };
  if (/\bwhy (aren'?t|are ?n'?t|are not|isn'?t|is not)\b.*\b(convert|booking|book|closing|close|working)/.test(t) || /\bfunnel\b/.test(t)) return { kind: 'funnel' };
  if (/\b(prepare|draft|create|plan) (a |an )?(ad |ads )?campaign\b/.test(t)) {
    const trade = /\bfor (?:local )?([a-z][a-z -]{2,30}?)(?: in | around | near |,|\.|$| with | at | for \$)/.exec(t)?.[1]?.trim() ?? null;
    const town = /\b(?:in|around|near) ([a-z][a-z .'-]{1,40}?)(?:,|\.|$| with | for | at | over )/.exec(t)?.[1]?.trim() ?? null;
    const money = /\$\s?(\d{2,6})/.exec(t);
    const days = /(\d{1,2}) ?days?\b/.exec(t);
    return { kind: 'prepare_campaign', trade, town, totalMinor: money ? Number(money[1]) * 100 : null, days: days ? Number(days[1]) : null };
  }
  if (/\b(find|search for|look for|get) (me )?(more )?([a-z -]+?) (around|in|near) /.test(t)) {
    const m = /\b(?:find|search for|look for|get) (?:me )?(?:more )?([a-z -]+?) (?:around|in|near) ([a-z .'-]+)/.exec(t)!;
    return { kind: 'find_leads', trade: m[1].trim().replace(/\b(leads?|businesses|shops?|companies)\b/g, '').trim() || null, place: m[2].trim() };
  }
  const run = RUNS.find(([re]) => re.test(t));
  if (run) return { kind: 'run', capability: run[1], channel: run[2] };
  return { kind: 'unknown' };
}

export const EXAMPLES = ['What do I need to do today?', 'Why aren\'t leads converting?', 'Prepare call cards', 'Prepare a campaign for local roofers in Mesa, $100 over 7 days', 'Pause referrals', 'Show me what agents finished'];

interface Answer { status: 'answered' | 'job_started' | 'opened_review' | 'clarify' | 'refused' | 'paused'; intent: string; lines: string[]; links: Array<{ label: string; href: string }>; data?: unknown }

export async function command(ctx: Ctx, text: string): Promise<Answer & { id: string }> {
  const m = requireRole(ctx, 'owner', 'manager');
  if (!text.trim()) throw invalid('Type a request.');
  const intent = parseCommand(text);
  const a = await execute(ctx, m.organizationId, m.id, intent);
  const row = await one<{ id: string }>(ctx.db, `insert into ops.ge_commands (organization_id, membership_id, text, intent, params, status, result) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [m.organizationId, m.id, text.slice(0, 1000), intent.kind, JSON.stringify(intent), a.status, JSON.stringify({ lines: a.lines, links: a.links })]);
  return { ...a, id: row!.id };
}

const money = (minor: number) => `$${(minor / 100).toFixed(minor % 100 ? 2 : 0)}`;

async function execute(ctx: Ctx, org: string, by: string, i: Intent): Promise<Answer> {
  switch (i.kind) {
    case 'approve':
      return { status: 'refused', intent: i.kind, lines: ['Approvals happen on the decision card, where you can see exactly what goes out. Nothing said here approves anything.'], links: [{ label: 'Needs you', href: '/app/overview' }] };
    case 'launch': {
      const p = await one<{ id: string }>(ctx.db, `select a.id from ops.approvals a join ops.ge_batches b on b.id=a.subject_id where a.organization_id=$1 and a.kind='growth_batch' and a.status='pending' and b.channel='paid_advertising' order by a.requested_at desc limit 1`, [org]);
      return p
        ? { status: 'opened_review', intent: i.kind, lines: ['A campaign draft is waiting. Review the exact account, creative, dates, budget and stop rule on its card. No ad account is connected, so even an approved draft cannot launch yet.'], links: [{ label: 'Open the campaign draft', href: `/app/overview/decision/approval:${p.id}` }] }
        : { status: 'clarify', intent: i.kind, lines: ['There is no campaign draft yet. Say, for example: "Prepare a campaign for local roofers in Mesa, $100 over 7 days".'], links: [] };
    }
    case 'today': {
      const d = await decisions(ctx, 'awaiting');
      if (!d.length) return { status: 'answered', intent: i.kind, lines: ['Nothing needs you right now.'], links: [] };
      return { status: 'answered', intent: i.kind, lines: [`${d.length} item${d.length === 1 ? '' : 's'} need${d.length === 1 ? 's' : ''} you. Most important first:`, ...d.slice(0, 5).map((x, n) => `${n + 1}. ${x.title}: ${x.recommendation}`)], links: d.slice(0, 5).map((x) => ({ label: x.title, href: x.href })) };
    }
    case 'digest': {
      const g = await digestOf(ctx, org, 24);
      const c = g.completed;
      return { status: 'answered', intent: i.kind, data: g, lines: [
        `In the last 24 hours: ${c.jobs} job${c.jobs === 1 ? '' : 's'} finished, ${c.approvedInternally} draft${c.approvedInternally === 1 ? '' : 's'} approved internally after review, ${c.revisions} correction${c.revisions === 1 ? '' : 's'} made, ${c.stoppedByReview} stopped by review, ${c.sentAndConfirmed} sent and confirmed.`,
        `${c.waitingForYou} wait${c.waitingForYou === 1 ? 's' : ''} for your approval.`, ...(g.failures.jobs || g.failures.blockedActions ? [`Problems: ${g.failures.jobs} failed job${g.failures.jobs === 1 ? '' : 's'}, ${g.failures.blockedActions} blocked action${g.failures.blockedActions === 1 ? '' : 's'}.`] : [])],
        links: [{ label: 'Autonomy and activity', href: '/app/outreach/autonomy' }] };
    }
    case 'funnel': {
      const f = await funnel(ctx, 30);
      const steps: Array<[string, { n: number; d: number; pct: number | null }]> = [['leads approved from research', f.rates.eligible_of_researched], ['approved leads called', f.rates.called_of_eligible], ['calls that became conversations', f.rates.conversation_of_called], ['conversations that booked', f.rates.booked_of_conversation]];
      const measurable = steps.filter(([, r]) => r.d >= 5 && r.pct != null);
      const weakest = measurable.sort((a, b) => (a[1].pct ?? 0) - (b[1].pct ?? 0))[0];
      return { status: 'answered', intent: i.kind, data: f, lines: [
        `Last 30 days (observed): ${steps.map(([l, r]) => `${r.n} of ${r.d} ${l}`).join('; ')}.`,
        weakest ? `The weakest measured step is "${weakest[0]}" at ${weakest[1].pct}%. That is where to test next (a hypothesis, not a proven cause).` : 'There is not enough data yet to say which step is weakest (each step needs at least 5).',
        weakest?.[0] === 'approved leads called' ? 'Suggested test: one focused calling block a day for a week, then compare.' : weakest?.[0] === 'calls that became conversations' ? 'Suggested test: call at a different time of day for a week (same script), then compare.' : weakest ? 'Suggested test: change one thing in the pitch for the next 20 conversations, then compare.' : 'Suggested next step: keep logging every call outcome.',
      ], links: [{ label: 'Outreach analytics', href: '/app/outreach/analytics' }] };
    }
    case 'find_leads': {
      if (!i.trade || !i.place) return { status: 'clarify', intent: i.kind, lines: ['Which trade, and around which town?'], links: [] };
      return { status: 'opened_review', intent: i.kind, lines: [`Search plan: ${i.trade} around ${i.place}, up to 25 qualified leads, the usual evidence rules. It finds and scores only; nobody is contacted. Start it in Find leads (the search uses your saved limits).`],
        links: [{ label: `Find ${i.trade} around ${i.place}`, href: `/app/outreach/find?industry=${encodeURIComponent(i.trade)}&q=${encodeURIComponent(i.place)}` }] };
    }
    case 'prepare_campaign': {
      if (!i.trade || !i.totalMinor || !i.days) return { status: 'clarify', intent: i.kind, lines: [`To draft it I need ${[!i.trade && 'the trade', !i.totalMinor && 'the total budget', !i.days && 'how many days'].filter(Boolean).join(', ')}. Example: "Prepare a campaign for local roofers in Mesa, $100 over 7 days".`], links: [] };
      const j = await startJob(ctx, org, { channel: 'paid_advertising', capabilityKey: 'paid.analyze', trigger: 'command', input: { trade: i.trade, town: i.town, total_minor: i.totalMinor, days: i.days }, idempotencyKey: `cmd:campaign:${i.trade}:${i.town ?? ''}:${i.totalMinor}:${i.days}:${ctx.now().toISOString().slice(0, 13)}`, createdBy: by });
      return { status: j.state === 'paused' ? 'refused' : 'job_started', intent: i.kind, lines: j.state === 'paused' ? [`Not started: ${j.blocker}.`] : [`Drafting a paused campaign: ${i.trade}${i.town ? ` in ${i.town}` : ''}, ${money(i.totalMinor)} over ${i.days} days, with a stop rule. It will wait for your approval, and nothing launches without a connected ad account.`], links: [{ label: 'Paid advertising', href: '/app/outreach/channel/paid_advertising' }], data: j };
    }
    case 'run': {
      const j = await startJob(ctx, org, { channel: i.channel, capabilityKey: i.capability, trigger: 'command', idempotencyKey: `cmd:${i.capability}:${ctx.now().toISOString().slice(0, 16)}`, createdBy: by });
      return { status: j.state === 'paused' ? 'refused' : 'job_started', intent: i.kind, lines: j.state === 'paused' ? [`Not started: ${j.blocker}.`] : ['Started. Drafts are reviewed before anything reaches you; you will see the result under "Handled by agents".'], links: [{ label: 'Open the channel', href: `/app/outreach/channel/${i.channel}` }], data: j };
    }
    case 'pause': {
      if (!i.scope) return { status: 'clarify', intent: i.kind, lines: [`Pause what? Say "pause everything" or name a channel (${CHANNELS.map((c) => c.replace(/_/g, ' ')).join(', ')}).`], links: [] };
      if (i.scope === 'all') {
        const s = await settings(ctx.db, org);
        const r = await setGlobalPause(ctx, { paused: true, reason: i.reason, expectedVersion: s.version });
        return { status: 'paused', intent: i.kind, lines: ['Everything is paused: no new work starts and nothing approved is sent.', ...(r.held ? [`${r.held} approved item${r.held === 1 ? ' was' : 's were'} held back.`] : []), ...(r.note ? [r.note] : []), 'Ads already running on a provider are not stopped by this; pause them in the ad account.'], links: [{ label: 'Autonomy', href: '/app/outreach/autonomy' }] };
      }
      const ch = await one<{ version: number }>(ctx.db, `select version from ops.ge_channels where organization_id=$1 and channel=$2`, [org, i.scope]);
      await setChannel(ctx, i.scope, { paused: true, reason: i.reason, expectedVersion: ch?.version ?? 1 });
      return { status: 'paused', intent: i.kind, lines: [`${i.scope.replace(/_/g, ' ')} is paused. Work already with a provider is reconciled, not stopped.`], links: [{ label: 'Open the channel', href: `/app/outreach/channel/${i.scope}` }] };
    }
    default:
      return { status: 'clarify', intent: 'unknown', lines: ['I can answer from your real numbers and start internal work. Try one of these:', ...EXAMPLES.map((e) => `• ${e}`)], links: [] };
  }
}
