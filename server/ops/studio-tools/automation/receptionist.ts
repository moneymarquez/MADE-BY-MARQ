import { z } from 'zod';
import type { TranscriptTurn, VoiceAgentConfig } from '../../connectors/voice';

// Receptionist configuration (master brief §7: incoming call → AI → qualify
// → schedule → CRM → confirmation). The stored shape is the existing
// VoiceAgentConfig (connectors/voice.ts) plus the parts a receptionist
// needs that the vendor-neutral interface leaves to us: voice preference,
// personality, knowledge entries, qualification questions, booking rules
// and escalation. No vendor is chosen (D-37): `llm.model` stays
// 'unselected' and nothing is provisioned.
//
// Test conversations are SCRIPTED: the replies come from this configuration
// by fixed rules (greeting or after-hours message, knowledge entries matched
// by keyword, qualification questions in order, first open slot from the
// booking rules, escalation keywords). No model is called and no call is
// placed. The transcript goes through the fixture voice adapter.

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const E164 = /^\+[1-9]\d{7,14}$/;
const window = z.object({ open: z.string().regex(HHMM), close: z.string().regex(HHMM) }).strict().refine((w) => w.open < w.close, 'A window closes after it opens.');
const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);

export const receptionistSchema = z.object({
  timezone: z.string().min(1).max(60).refine((tz) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } }, 'Unknown time zone.'),
  businessHours: z.object(Object.fromEntries(DAYS.map((d) => [d, z.array(window).max(3).default([])])) as Record<(typeof DAYS)[number], z.ZodDefault<z.ZodArray<typeof window>>>).strict(),
  greeting: z.string().trim().min(1).max(500),
  afterHoursMessage: z.string().trim().min(1).max(500),
  voice: z.object({ preference: z.string().max(120).default('') }).strict(),
  personality: z.string().max(1000).default(''),
  knowledge: z.array(z.object({ id, question: z.string().trim().min(1).max(200), answer: z.string().trim().min(1).max(1000), keywords: z.array(z.string().trim().min(2).max(40)).max(10).default([]) }).strict()).max(50),
  qualificationQuestions: z.array(z.object({ id, question: z.string().trim().min(1).max(200), field: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), required: z.boolean().default(true) }).strict()).max(15),
  booking: z.object({ enabled: z.boolean(), serviceName: z.string().max(80).default(''), appointmentMinutes: z.number().int().min(15).max(240), leadTimeHours: z.number().int().min(0).max(336), bufferMinutes: z.number().int().min(0).max(120) }).strict(),
  transfer: z.object({ mode: z.enum(['cold', 'warm']), targetE164: z.string().regex(E164, 'A transfer number is E.164, like +15555550100.').nullable() }).strict(),
  escalation: z.object({ keywords: z.array(z.string().trim().min(2).max(40)).max(20), action: z.enum(['transfer', 'take_message']), message: z.string().trim().min(1).max(500) }).strict(),
  recording: z.object({ enabled: z.boolean(), disclosureText: z.string().trim().max(500).nullable(), retentionDays: z.number().int().min(1).max(730) }).strict(),
}).strict().superRefine((c, x) => {
  if (c.recording.enabled && !c.recording.disclosureText) x.addIssue({ code: 'custom', path: ['recording', 'disclosureText'], message: 'Recording needs a disclosure text (and counsel review, OT-LEGAL-02).' });
  const fields = c.qualificationQuestions.map((q) => q.field);
  if (new Set(fields).size !== fields.length) x.addIssue({ code: 'custom', path: ['qualificationQuestions'], message: 'Each question stores into its own field.' });
});
export type ReceptionistConfig = z.infer<typeof receptionistSchema>;

export function defaultReceptionist(timezone: string): ReceptionistConfig {
  return {
    timezone, businessHours: { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] },
    greeting: 'Thanks for calling. How can I help?', afterHoursMessage: 'Thanks for calling. We are closed right now.',
    voice: { preference: '' }, personality: '', knowledge: [], qualificationQuestions: [],
    booking: { enabled: false, serviceName: '', appointmentMinutes: 30, leadTimeHours: 2, bufferMinutes: 0 },
    transfer: { mode: 'cold', targetE164: null },
    escalation: { keywords: [], action: 'take_message', message: 'Let me get someone from the team for you.' },
    recording: { enabled: false, disclosureText: null, retentionDays: 30 },
  };
}

/** The VoiceAgentConfig part, for the vendor-neutral voice adapter. */
export function toVoiceAgentConfig(c: ReceptionistConfig): VoiceAgentConfig {
  return { providerAgentId: null, timezone: c.timezone, businessHours: c.businessHours, greeting: c.greeting, transfer: c.transfer, recording: c.recording, llm: { vendor: 'anthropic', model: 'unselected' }, status: 'draft' };
}

// ── Time in the client's zone ───────────────────────────────────────────
function local(at: Date, tz: string): { day: (typeof DAYS)[number]; minutes: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, x.value]));
  const day = String(p.weekday).toLowerCase().slice(0, 3) as (typeof DAYS)[number];
  return { day, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function withinHours(c: Pick<ReceptionistConfig, 'businessHours' | 'timezone'>, at: Date): boolean {
  const l = local(at, c.timezone);
  return (c.businessHours[l.day] ?? []).some((w) => l.minutes >= mins(w.open) && l.minutes < mins(w.close));
}

/** First start at or after at + lead time (15-minute grid) whose whole
 *  appointment (plus buffer) fits one business-hours window; up to 14 days. */
export function firstSlot(c: ReceptionistConfig, at: Date, skip = 0): Date | null {
  const step = 15 * 60_000;
  let t = Math.ceil((at.getTime() + c.booking.leadTimeHours * 3600_000) / step) * step;
  const end = at.getTime() + 14 * 86400_000;
  const len = c.booking.appointmentMinutes + c.booking.bufferMinutes;
  let found = 0;
  for (; t <= end; t += step) {
    const l = local(new Date(t), c.timezone);
    if ((c.businessHours[l.day] ?? []).some((w) => l.minutes >= mins(w.open) && l.minutes + len <= mins(w.close))) {
      if (found === skip) return new Date(t);
      found += 1;
      t += (c.booking.appointmentMinutes - 15) * 60_000; // next distinct slot
    }
  }
  return null;
}
export const slotText = (d: Date, tz: string) => new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d);

// ── Scripted conversation ───────────────────────────────────────────────
export type FlowStage = 'call' | 'ai' | 'qualify' | 'schedule' | 'crm' | 'confirmation';
export interface FlowStep { stage: FlowStage; status: 'done' | 'would_do' | 'skipped'; detail: string }
export interface ScriptOutcome {
  withinHours: boolean; answers: Record<string, string>; missingRequired: string[]; knowledgeUsed: string[];
  escalated: boolean; transfer: { mode: 'cold' | 'warm'; to: string } | null; tookMessage: boolean;
  slot: string | null; slotText: string | null; confirmed: boolean; flow: FlowStep[];
}

const YES = /\b(yes|yeah|yep|sure|ok|okay|confirm|please do|sounds good|that works)\b/i;
const NO = /\b(no|nope|another|different|later)\b/i;
const words = (s: string) => s.toLowerCase().match(/[a-z0-9']+/g) ?? [];

function matchKnowledge(c: ReceptionistConfig, msg: string) {
  const m = msg.toLowerCase();
  const ws = new Set(words(msg));
  return c.knowledge.find((k) => (k.keywords.length ? k.keywords.some((kw) => m.includes(kw.toLowerCase())) : words(k.question).filter((w) => w.length >= 5).some((w) => ws.has(w))));
}

export function runScript(c: ReceptionistConfig, callerTurns: string[], at: Date): { turns: TranscriptTurn[]; outcome: ScriptOutcome } {
  const turns: TranscriptTurn[] = [];
  let sec = 0;
  const say = (role: 'agent' | 'caller', text: string) => { turns.push({ role, text, atSec: sec }); sec += Math.max(3, Math.ceil(text.length / 15)); };
  const open = withinHours(c, at);
  const o: ScriptOutcome = { withinHours: open, answers: {}, missingRequired: [], knowledgeUsed: [], escalated: false, transfer: null, tookMessage: false, slot: null, slotText: null, confirmed: false, flow: [] };
  say('agent', open ? c.greeting : c.afterHoursMessage);
  let q = -1; // -1: waiting for the reason for calling
  let offered: Date | null = null;
  let skip = 0;
  let done = false;
  const nextPrompt = (): string => {
    if (q < c.qualificationQuestions.length) return c.qualificationQuestions[q].question;
    if (!c.booking.enabled) { done = true; return 'Thank you, I have what I need. Someone from the team will follow up.'; }
    offered = firstSlot(c, at, skip);
    if (!offered) { done = true; return 'I could not find an opening in the next two weeks. Someone from the team will call you back to schedule.'; }
    return `I can book ${c.booking.serviceName ? `your ${c.booking.serviceName}` : 'you'} for ${slotText(offered, c.timezone)}. Shall I confirm that?`;
  };
  for (const raw of callerTurns) {
    const msg = raw.trim();
    if (!msg) continue;
    say('caller', msg);
    const lower = msg.toLowerCase();
    if (c.escalation.keywords.some((k) => lower.includes(k.toLowerCase()))) {
      o.escalated = true;
      if (c.escalation.action === 'transfer' && c.transfer.targetE164 && open) {
        o.transfer = { mode: c.transfer.mode, to: c.transfer.targetE164 };
        say('agent', `${c.escalation.message} I am transferring you now.`);
      } else {
        o.tookMessage = true;
        say('agent', `${c.escalation.message} I will take a message and someone will call you back.`);
      }
      break;
    }
    if (done) {
      const k = matchKnowledge(c, msg);
      if (k) { o.knowledgeUsed.push(k.id); say('agent', `${k.answer} Is there anything else?`); } else say('agent', 'Thank you for calling. Goodbye.');
      continue;
    }
    if (offered) {
      if (YES.test(msg) && !NO.test(msg)) {
        o.confirmed = true;
        o.slot = (offered as Date).toISOString();
        o.slotText = slotText(offered, c.timezone);
        say('agent', `You are booked for ${o.slotText}. You will get a confirmation shortly.`);
        done = true;
        continue;
      }
      skip += 1;
      say('agent', nextPrompt());
      continue;
    }
    const k = msg.endsWith('?') || q === -1 ? matchKnowledge(c, msg) : undefined;
    if (k) o.knowledgeUsed.push(k.id);
    if (q === -1) o.answers.reason = msg;
    else if (!(k && msg.endsWith('?'))) o.answers[c.qualificationQuestions[q].field] = msg;
    if (!(k && msg.endsWith('?') && q >= 0)) q += 1;
    say('agent', `${k ? `${k.answer} ` : ''}${nextPrompt()}`);
  }
  if (offered && !o.confirmed) o.slotText = slotText(offered, c.timezone);
  o.missingRequired = c.qualificationQuestions.filter((x) => x.required && !o.answers[x.field]).map((x) => x.field);
  const qualified = !o.escalated && o.missingRequired.length === 0 && 'reason' in o.answers;
  o.flow = [
    { stage: 'call', status: 'done', detail: `Test call ${open ? 'inside' : 'outside'} business hours (no call placed).` },
    { stage: 'ai', status: 'done', detail: `Scripted replies from this configuration; no model called.${o.knowledgeUsed.length ? ` ${o.knowledgeUsed.length} knowledge answer(s) used.` : ''}` },
    { stage: 'qualify', status: qualified ? 'done' : 'skipped', detail: qualified ? `All ${c.qualificationQuestions.length} question(s) answered.` : o.escalated ? 'Escalated before qualifying.' : `Missing: ${o.missingRequired.length ? o.missingRequired.join(', ') : 'the reason for calling'}.` },
    { stage: 'schedule', status: o.confirmed ? 'would_do' : 'skipped', detail: o.confirmed ? `Would book ${o.slotText}. Nothing was scheduled.` : c.booking.enabled ? 'No slot confirmed.' : 'Booking is off.' },
    { stage: 'crm', status: qualified || o.tookMessage ? 'would_do' : 'skipped', detail: qualified || o.tookMessage ? `Would create or update the contact with ${Object.keys(o.answers).length} answer(s). Nothing was written.` : 'Nothing to record.' },
    { stage: 'confirmation', status: o.confirmed ? 'would_do' : 'skipped', detail: o.confirmed ? 'Would send the booking confirmation. Nothing was sent.' : o.transfer ? `Would transfer (${o.transfer.mode}) to ${o.transfer.to}.` : 'No confirmation.' },
  ];
  return { turns, outcome: o };
}
