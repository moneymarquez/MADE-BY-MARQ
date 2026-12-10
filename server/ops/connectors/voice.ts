import { hmacHex, safeEqual } from '../crypto';
import { FixtureBase, seedInt, type ConnectorAdapterBase, type GuardSpec } from './base';

// Voice-receptionist capability: INTERFACE AND FIXTURE ONLY (decision
// D-37: the vendor is undecided; research shortlist in
// docs/crm/research/voice-receptionist.md, every vendor fact unverified).
// The fixture never provisions an agent, buys a number or places a call.
// Shapes follow the research doc's adapter sketch (§6).

export interface WeeklyHours { [day: string]: Array<{ open: string; close: string }> }
export interface VoiceAgentConfig {
  /** Set by a provider after provisioning; null in a draft. */
  providerAgentId: string | null;
  timezone: string;
  businessHours: WeeklyHours;
  greeting: string;
  transfer: { mode: 'cold' | 'warm'; targetE164: string | null };
  /** Recording stays off until counsel review (OT-LEGAL-02). */
  recording: { enabled: boolean; disclosureText: string | null; retentionDays: number };
  llm: { vendor: 'anthropic'; model: string };
  status: 'draft';
}
export interface PhoneNumberRef { e164: string; source: 'fixture' | 'provider' | 'ported'; capabilities: Array<'voice' | 'sms'> }
export interface TranscriptTurn { role: 'agent' | 'caller'; text: string; atSec: number }
export type VoiceEvent =
  | { type: 'call.started'; callId: string; from: string; to: string; at: string }
  | { type: 'call.transferred'; callId: string; mode: 'cold' | 'warm'; to: string; at: string }
  | { type: 'call.ended'; callId: string; durationSec: number; endedReason: string; at: string }
  | { type: 'call.analyzed'; callId: string; transcript: TranscriptTurn[]; summary: string | null; at: string };
export interface VoiceCall { callId: string; from: string; to: string; status: 'in_progress' | 'transferred' | 'ended'; startedAt: string; durationSec: number | null; transcript: TranscriptTurn[] | null; summary: string | null }

export interface VoiceConnector extends ConnectorAdapterBase {
  readonly family: 'voice';
  getAgentConfig(): Promise<VoiceAgentConfig>;
  /** Saves a draft config in the fixture; nothing is provisioned anywhere. */
  saveAgentConfigDraft(i: Partial<Omit<VoiceAgentConfig, 'providerAgentId' | 'status'>>): Promise<VoiceAgentConfig>;
  phoneNumber(): Promise<PhoneNumberRef>;
  /** Verifies the webhook signature over the raw body and applies the event
   *  to this client's calls. Events for another client's agent are refused. */
  receiveWebhook(i: { rawBody: string; headers: Record<string, string | undefined> }): Promise<VoiceEvent>;
  listCalls(): Promise<VoiceCall[]>;
  transcript(i: { callId: string }): Promise<{ callId: string; transcript: TranscriptTurn[]; summary: string | null }>;
  transferToHuman(i: { callId: string; mode: 'cold' | 'warm'; targetE164: string }): Promise<VoiceEvent>;
}

export const VOICE_GUARDS: GuardSpec<VoiceConnector> = {};

/** Fixture-only webhook secret (public on purpose; never used outside the fixture). */
export const FIXTURE_VOICE_WEBHOOK_SECRET = 'voice_fixture_webhook_secret_not_real';
export const FIXTURE_VOICE_SIGNATURE_HEADER = 'x-fixture-voice-signature';
export const signFixtureVoiceWebhook = (raw: string) => `sha256=${hmacHex(FIXTURE_VOICE_WEBHOOK_SECRET, raw)}`;

const E164 = /^\+[1-9]\d{7,14}$/;

interface State { config: VoiceAgentConfig; number: PhoneNumberRef; agentRef: string; calls: Map<string, VoiceCall>; events: VoiceEvent[] }

export class FixtureVoice extends FixtureBase implements VoiceConnector {
  readonly family = 'voice' as const;
  private get st(): State {
    return this.world.bucket(this.scope, 'voice', () => {
      const s = this.seed();
      return {
        config: {
          providerAgentId: null, timezone: 'America/Denver', businessHours: { mon: [{ open: '09:00', close: '17:00' }] }, greeting: 'Thanks for calling. How can I help?',
          transfer: { mode: 'cold', targetE164: null }, recording: { enabled: false, disclosureText: null, retentionDays: 30 }, llm: { vendor: 'anthropic', model: 'unselected' }, status: 'draft',
        },
        // 555-01XX numbers are reserved for fiction.
        number: { e164: `+1555010${String(seedInt(s, 0, 100)).padStart(2, '0')}`, source: 'fixture', capabilities: ['voice'] },
        agentRef: `fx_agent_${this.short()}`,
        calls: new Map(),
        events: [],
      } satisfies State;
    });
  }
  private call(id: string) { return this.st.calls.get(id) ?? this.notFound(`Call ${id}`); }

  /** The fixture agent id a webhook must name to reach this client. */
  get agentRef() { return this.st.agentRef; }

  async testConnection() {
    this.enter('voice', 'testConnection');
    return { ok: true as const, account: `fixture-voice-${this.short()}`, detail: `number ${this.st.number.e164} (fixture)` };
  }
  async getAgentConfig() {
    this.enter('voice', 'getAgentConfig');
    return structuredClone(this.st.config);
  }
  async saveAgentConfigDraft(i: Partial<Omit<VoiceAgentConfig, 'providerAgentId' | 'status'>>) {
    this.enter('voice', 'saveAgentConfigDraft');
    if (i.transfer?.targetE164 && !E164.test(i.transfer.targetE164)) this.invalid('A transfer number must be E.164, like +15555550100.');
    if (i.recording?.enabled && !i.recording.disclosureText) this.invalid('Recording needs a disclosure text (and counsel review, OT-LEGAL-02).');
    if (i.greeting !== undefined && (!i.greeting.trim() || i.greeting.length > 500)) this.invalid('A greeting is 1–500 characters.');
    this.st.config = { ...this.st.config, ...structuredClone(i), providerAgentId: null, status: 'draft' };
    return structuredClone(this.st.config);
  }
  async phoneNumber() {
    this.enter('voice', 'phoneNumber');
    return { ...this.st.number, capabilities: [...this.st.number.capabilities] };
  }
  async receiveWebhook(i: { rawBody: string; headers: Record<string, string | undefined> }) {
    this.enter('voice', 'receiveWebhook');
    const sig = i.headers[FIXTURE_VOICE_SIGNATURE_HEADER];
    if (!sig || !safeEqual(sig, signFixtureVoiceWebhook(i.rawBody))) this.forbidden('The webhook signature does not match.');
    let body: { agentRef?: string; event?: VoiceEvent };
    try { body = JSON.parse(i.rawBody); } catch { return this.invalid('The webhook body is not JSON.'); }
    if (body.agentRef !== this.st.agentRef) this.forbidden('This event belongs to a different client’s agent.');
    const e = body.event;
    if (!e || typeof e.callId !== 'string') return this.invalid('The webhook has no event.');
    const calls = this.st.calls;
    if (e.type === 'call.started') {
      if (!calls.has(e.callId)) calls.set(e.callId, { callId: e.callId, from: e.from, to: e.to, status: 'in_progress', startedAt: e.at, durationSec: null, transcript: null, summary: null });
    } else if (e.type === 'call.ended') {
      const c = this.call(e.callId);
      c.status = 'ended';
      c.durationSec = e.durationSec;
    } else if (e.type === 'call.analyzed') {
      const c = this.call(e.callId);
      c.transcript = e.transcript;
      c.summary = e.summary;
    } else if (e.type !== 'call.transferred') return this.invalid('Unknown event type.');
    this.st.events.push(e);
    return structuredClone(e);
  }
  async listCalls() {
    this.enter('voice', 'listCalls');
    return [...this.st.calls.values()].map((c) => structuredClone(c));
  }
  async transcript(i: { callId: string }) {
    this.enter('voice', 'transcript');
    const c = this.call(i.callId);
    if (!c.transcript) this.notFound(`Transcript for call ${i.callId}`);
    return { callId: c.callId, transcript: structuredClone(c.transcript), summary: c.summary };
  }
  async transferToHuman(i: { callId: string; mode: 'cold' | 'warm'; targetE164: string }) {
    this.enter('voice', 'transferToHuman');
    const c = this.call(i.callId);
    if (c.status !== 'in_progress') this.invalid('Only a call in progress can be transferred.');
    if (!E164.test(i.targetE164)) this.invalid('The transfer number must be E.164.');
    c.status = 'transferred';
    const e: VoiceEvent = { type: 'call.transferred', callId: c.callId, mode: i.mode, to: i.targetE164, at: this.now().toISOString() };
    this.st.events.push(e);
    return e;
  }
}
