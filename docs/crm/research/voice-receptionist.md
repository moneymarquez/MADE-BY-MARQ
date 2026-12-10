# AI receptionist infrastructure research (decision D-37)

Prepared 2026-12-10 for Made by Marq. Research only: no accounts, API calls, numbers or spend.

## Read this first: how far to trust these figures

- **This session could not open any vendor page.** Every direct fetch (vapi.ai, retellai.com, bland.ai, synthflow.ai, docs.vapi.ai, telnyx.com, twilio.com) failed. The network blocks these hosts; this is owner task **OT-NET-01**.
- Every fact below comes from **web search result summaries** read on 2026-12-10. Most summaries cite the vendor's own domain, but I could not open those pages to check the wording, date or context. Under the rules for this task, **every price, limit and capability in this report is therefore unverified**, even where the vendor's own domain is cited. Treat each figure as a lead to confirm, not a fact.
- Claude model prices come from Anthropic's bundled API reference in this tool (cached 2026-11-03), not from a live public page. They are **unverified** for today as well.
- **Count:** 0 facts verified by reading the source page; about 95 facts unverified (the fact register in section 9 has 94 entries). The 2026 pricing of Vapi, Synthflow and Ultravox appears to have changed recently, so re-check them first.
- To verify: allow the hosts in section 9 (OT-NET-01), or paste the pricing and documentation pages. Then re-run the checks in section 9.

---

## 1. Summary and recommended shortlist for a fixture-first pilot

**Key point.** Made by Marq's CRM will be the white-label layer: clients see your brand, your portal and your invoices. The voice vendor therefore does **not** need a reseller dashboard. It needs:
1. an API to create one agent and one number per client;
2. signed webhooks and tool calls into your Node backend;
3. reliable transfer to a person;
4. a BAA for clinics;
5. Claude as the reasoning model, if you want that.

Agency "white-label" plans (Synthflow, Trillet, Vapify and similar) mostly add a dashboard you would not use, and lock you in.

**Recommended shortlist (all figures unverified):**

| # | Candidate | Why | Main trade-off |
|---|---|---|---|
| 1 | **Retell AI** (turnkey) | Claude models listed natively. Free self-serve BAA. SOC 2 Type I and II. Retention set per agent (1 day to 2 years). Documented cold, warm and "agentic warm" transfer. HMAC-signed webhooks with a Node SDK. 20 concurrent calls included. SMS and A2P support. | No API to create workspaces, so you would run one workspace with an agent per client. Weak native white-labelling (not needed). An independent benchmark run by a competitor rated it slow. Estimated cost about $0.09–0.13/min all-in. |
| 2 | **Vapi** (turnkey, developer-first) | Most flexible API. Native Anthropic provider and bring-your-own Anthropic key. Squads, transfer tool with warm modes, live call control, HMAC webhook example. Imports Twilio numbers per client. | Pricing restructured in late 2026 (Core $29 with 10 lines; Pro from $999/mo). HIPAA add-on reportedly $2,000/mo. EU region only on Premier. Community reports of Claude latency. Estimated cost about $0.10–0.12/min plus plan fee. |
| 3 | **Build your own: LiveKit Agents (Node) + Telnyx or Twilio SIP + Deepgram Flux + Cartesia + Claude Haiku 5.5** | Lowest per-minute cost (about $0.065–0.075). First-class Node Anthropic plugin. No platform lock-in: you own prompts, data and numbers. Per-client numbers and config live in your Postgres. | Much more engineering: turn-taking, transfer, recording and monitoring. You must hold separate BAAs with each vendor for HIPAA. LiveKit Build plan is capped at 5 concurrent sessions. Best as phase 2 once volume justifies it. |

**Alternate:** ElevenLabs Agents. It leads on voice quality, has HMAC post-call webhooks, offers Claude among its LLMs and supports SIP or Twilio. Its BAA appears to be Enterprise-only. Promote it if voice naturalness tests poorly on 1–2.

**Not recommended:**
- **Air AI:** FTC lawsuit (Aug 2025) and settlement (Mar 2026) banning it from marketing business opportunities.
- **Bland:** self-hosted models only, so no Claude. BAA on Enterprise only. $0.12–0.14/min.
- **Synthflow:** no Claude found. White-label moved to annual enterprise contracts (reportedly from $30k/yr).
- **Ultravox:** acquired by Inworld, pricing in flux. Its built-in speech model is not Claude.
- **SignalWire AI Agent:** $0.16/min bundled, with the LLM chosen by the vendor.

**Pilot approach (fits D-37 option A):**
1. Build the provider-adapter interface (section 6) with a **fixture provider** that replays recorded webhook payloads.
2. After OT-LEGAL-02 (counsel) and OT-NET-01 (verification), run contract tests against Retell and Vapi trial accounts, with owner approval for any sign-up.
3. Measure latency and voice quality on real calls before choosing.

---

## 2. Comparison table

Scores run from 1 (poor) to 5 (strong) and are my judgement from **unverified** search data. "?" means no data was found.

| Criterion | Retell AI | Vapi | ElevenLabs Agents | Bland | Synthflow | DIY: LiveKit + Telnyx/Twilio + Deepgram + Cartesia + Claude | DIY alt: Deepgram Voice Agent API + Twilio + Claude | DIY alt: OpenAI Realtime + SIP |
|---|---|---|---|---|---|---|---|---|
| 1 Voice quality | 4 (choice of ElevenLabs, Cartesia and others) | 4 (bring any TTS) | 5 (in-house TTS) | 3 (own TTS) | 3 | 4 (Cartesia or ElevenLabs) | 4 | 4 (speech-to-speech) |
| 2 Latency (published) | 3: about 600 ms server-side (vendor); a competitor's test rated it slowest | 3: "<500 ms" on the homepage, "~800 ms" in the FAQ; community reports Claude slower | 4: orchestration overhead under 100 ms (vendor) | ? | 3: "<500 ms" transport only (vendor) | 4: you tune it; Cartesia TTFA under 90 ms (vendor) | 4 | 5 (single model) |
| 3 API: tools, webhooks, transcripts, recordings | 5 | 5 | 4 | 3 (?) | 3 | 5 (you build it) | 4 | 3 |
| 4 Cost per min all-in (est.) | 3: about $0.09–0.13 | 3: about $0.10–0.12 plus plan | 4: about $0.09 plus plan | 2: about $0.13–0.15 | 2: $1,400/mo for 6k min, $0.12 over (old tier) | 5: about $0.065–0.075 | 4: about $0.076 | 3: about $0.03–0.07 plus telephony (rough) |
| 5 Concurrency | 4: 20 included, $8/line/mo, burst $0.10/min | 3: Core 10, Pro 30, $10/line/mo | ? | 3: Start 10, Build 50 | 3: 80 on Agency (old) | 3: LiveKit Build 5, Ship 20, Scale 50–600 | ? | ? |
| 6 Multi-tenant / white-label | 2: no workspace API; widget token only | 3: organizations (Pro includes 10); per-number import | ? | 2 | 4: subaccounts (but enterprise) | 5: yours | 5: yours | 5: yours |
| 7 Human transfer | 5: cold, warm and agentic warm over SIP REFER/INVITE | 5: transfer tool, warm modes, SIP URI, live control URL | 3 (?) | 3: transfer billed per minute | 3 (?) | 4: LiveKit SIP transfer (build it) | 3 (?) | 2 |
| 8 Node/TS + webhook signing | 5: `retell-sdk`, `x-retell-signature` HMAC | 4: HMAC `x-vapi-signature` in docs example; SDK not checked | 4: `ElevenLabs-Signature` HMAC; SDK verifies | ? | ? | 5: `@livekit/agents` + Anthropic plugin | 3 | 4 |
| 9 Compliance | 5: SOC 2 I/II, free self-serve BAA, per-agent retention | 3: SOC 2 II; HIPAA add-on $2,000/mo (conflicting); EU only on Premier | 3: BAA Enterprise (conflicting) | 3: SOC 2 II; BAA Enterprise | 4: SOC 2 II, ISO, BAA with HIPAA setting | 3: assemble BAAs (Twilio BAA needs Editions) | 3 | 3 |
| 10 Numbers, SMS, A2P, STIR/SHAKEN | 4: Retell numbers, SMS $20/no/mo + $0.01, A2P, branded caller ID | 3: own numbers or imported Twilio; no bulk import | 3: SIP/Twilio | 3 | 3 | 4: carrier-native (Telnyx/Twilio Trust Hub) | 4 | 3 |
| 11 Vendor risk / lock-in | 3: funded, fast-moving; prompts exportable via API | 3: frequent pricing changes | 4: large vendor | 3 | 2: changing tiers | 5: open source | 4 | 4 |
| **Claude usable? (c)** | **Yes:** Claude listed on the pricing page; custom LLM also possible | **Yes:** `anthropic` and `anthropic-bedrock` providers, BYOK | **Yes:** Anthropic among native LLMs; custom LLM | **No:** self-hosted models only | **Not found:** own models + OpenAI | **Yes:** `@livekit/agents-plugin-anthropic` | **Yes, probably:** BYO-LLM tier (Anthropic not named) | **No:** OpenAI model is the brain |

---

## 3. Per-candidate notes

All items are **unverified** (search summaries, 2026-12-10). Source IDs refer to section 9.

### (a) Turnkey platforms

**Retell AI**
- **Pricing.** Voice engine $0.055/min; agent total $0.07–0.31/min depending on LLM and voice. Retell-number telephony $0.015/min; free if you bring your own SIP. TTS about $0.015–0.10/min. LLM from under 1¢ to about $0.32/min. Retell's worked example (GPT 5.1, platform voice, US number) comes to about $0.125/min. [S2, S3]
- **Concurrency.** 20 calls included; $8 per extra line per month; burst at a $0.10/min surcharge; no cap on Enterprise. [S2]
- **Claude.** The pricing page reportedly lists Claude models (the summary named a "Claude 5.5 Haiku" low end and a "Claude 5 Opus" high end; the exact names are **unverified**). A custom LLM over WebSocket is also documented. [S2, S6]
- **Compliance.** HIPAA and GDPR. SOC 2 Type 1 and Type 2. BAA self-signed at click-agreements.retellai.com at no fee. Zero-data-retention agreements with its LLM, STT and TTS subprocessors. Retention set per agent from 1 day to 2 years. Option to exclude PII from storage. [S4] Recording links in webhooks reportedly expire after 10 minutes (third-party guide). [S4]
- **Transfer.** Cold transfer (SIP INVITE by default, REFER if the carrier supports it). Warm transfer (SIP DIAL with P-Asserted-Identity). "Agentic warm" transfer. Caller-ID override depends on the carrier: Retell Twilio numbers support both modes; Retell Telnyx numbers support cold transfer only. [S5]
- **Webhooks.** HMAC-SHA256 in `x-retell-signature`, format `v={ts},d={hex}`. Node `retell-sdk` example. A `call_analyzed` event carries post-call analysis. Verify against the raw body. [S7]
- **SMS.** On Retell Twilio numbers or A2P-approved custom numbers. US only, not toll-free. $20/mo per number plus $0.01 per SMS. Branded caller ID and verified numbers available, US only. [S8]
- **Multi-tenant.** No API to create or switch workspaces. White-label limited to hiding "Powered by Retell" on the widget. [S9] For you this means one workspace with one agent and number per client, tagged with client metadata.
- **Latency.** About 600 ms server-side (vendor). A Telnyx-published benchmark claims Retell was slowest of five. [S10]

**Vapi**
- **Pricing.** Platform about $0.05/min, with providers passed through at cost. Late-2026 restructure: Core $29/mo with 10 concurrent lines; Pro at 10% of hosting with a $999/mo minimum, 30 lines, 10 organizations, 10 numbers, 180-day retention, ZDR and a 99% SLA. Extra lines $10 each per month. HIPAA add-on $2,000/mo with BAA, contradicted by a forum post that says there is no fee. [S11, S12]
- **Claude.** `anthropic` provider listing Claude Opus 4.6/4.5, Sonnet 5/4.6/4.5 and Haiku 4.5. The changelog adds `claude-haiku-5-5`. Also `anthropic-bedrock` (regional residency) and bring-your-own Anthropic key. [S13]
- **Compliance.** SOC 2 Type II, GDPR, HIPAA. EU region only with the Premier Success Package; orchestration runs on Vapi's US/EU infrastructure. [S14]
- **Latency.** "<500 ms" on the homepage, "~800 ms" in the FAQ. Community reports Claude via Bedrock feels slower than GPT. [S14]
- **API.** Function tools with a tool-calls webhook; async tools; Transfer Call tool to a number or SIP URI; dynamic `transfer-destination-request`; warm-transfer modes; `monitor.controlUrl` for live control. HMAC `x-vapi-signature` shown in a docs **example**, not a formal spec. [S15]
- **Numbers.** Import Twilio numbers one at a time; no bulk import. A number can belong to only one Vapi org. Forum mentions an account-level limit of 10 channels. [S16]

**ElevenLabs Agents (ElevenAgents)**
- **Pricing.** $0.08/min (burst $0.16) on paid plans; LLM and telephony at cost on top. No SIP-trunking fee. Works with Twilio, Telnyx, Vonage, Sinch and Plivo. SMS price conflicts ($0.010 vs $0.003). [S17]
- **Claude.** Anthropic is among the native providers, and is ZDR-eligible together with Gemini. Custom LLM also supported (adds two network hops). Orchestration overhead under 100 ms (vendor). [S18]
- **Webhooks.** HMAC via `ElevenLabs-Signature`; SDKs verify the signature and timestamp; retries for post-call webhooks. [S18]
- **Compliance.** BAA on Enterprise per one page; other pages say HIPAA is available more broadly. [S17]

**Bland**
- **Pricing.** Start $0.14/min with no fee; Build $0.12/min plus $299/mo; Enterprise custom. Transfer time $0.05 (Start) or $0.04 (Build) per minute. Concurrency 10 (Start) and 50 (Build). Telephony passed through; $0.015 minimum per outbound attempt. Replaced the flat $0.09 rate in Dec 2025. [S19]
- **Models and compliance.** Self-hosts its own models, so no Claude. SOC 2 Type II; HIPAA BAA on Enterprise; inconsistent pages. [S20]

**Synthflow**
- **Pricing.** Agency $1,400/mo ($1,250 yearly) with 6,000 minutes, $0.12 overage, 80 concurrent calls and unlimited subaccounts (older listing). Newer pages say white-label is part of an annual enterprise contract from about $30k/yr. [S21]
- **Claude and compliance.** Own LLMs plus OpenAI; Claude not found. SOC 2 Type 2, ISO 27001, HIPAA with BAA (one page says "self-attested"). Concurrency configurable per subaccount. [S22]

**Air AI.** FTC sued in Aug 2025. A March 2026 settlement bans it from marketing business opportunities, with an $18M judgment largely suspended. Court entry of the order was still pending in results. **Excluded.** [S23]

**Newer or agency-wrapper options found.** Ultravox: $0.05/min, PAYG capped at 5 concurrent, Pro $100/mo, acquired by Inworld. [S24] Trillet, Vapify (wraps Vapi), Autocalls and ConvoCore are agency white-label wrappers, priced from $99–699/mo per vendor blogs. [S25] Wrappers add cost and a second lock-in layer, and your CRM already provides the white-label layer, so they are **not recommended**.

### (b) Build-your-own components

**Telephony**
- **Twilio.** Inbound local $0.0085/min; local number $1.15/mo; toll-free $2.15/mo with $0.022/min inbound. Recording $0.0025/min plus $0.0005/min/mo storage. [S26] BAA available for HIPAA-eligible products. Voice and SIP are eligible for US area codes only. HIPAA needs Twilio Editions HIPAA accounts, and Secure Trunking (TLS/SRTP) for SIP. [S27] Subaccounts per client are a long-standing Twilio pattern (**unverified** here).
- **Telnyx.** Inbound local from $0.0032/min; outbound $0.005/min. Voice-AI engine $0.05/min (STT and TTS included; LLM extra). Numbers $1.00/mo, possibly lower (conflicting). [S28] Lists Anthropic models, but PHI workflows may be limited to Telnyx-hosted models. BAA terms conflict. [S29]
- **SignalWire.** AI Agent runtime $0.16/min bundled. Transport: SIP $0.003/min; PSTN $0.0066 inbound and $0.008 outbound. [S30]

**Speech and real-time models**
- **OpenAI Realtime.** `gpt-realtime-2.1` audio $32/$64 per million tokens; `-mini` $10/$20. Accepts SIP connections. OpenAI is the reasoning model, so Claude cannot be the brain (Claude could only sit behind it as a tool). [S31]
- **Deepgram Voice Agent API.** $0.075/min standard; $0.065 with your own LLM; $0.050 with your own LLM and TTS (pay as you go). [S32] Flux streaming STT $0.0065/min promo, list $0.0077. [S33]
- **Cartesia Sonic.** 1 credit per character, about 750–800 credits per minute of speech. Startup plan $49/mo for 1.25M credits. TTFA under 90 ms (vendor); 351 ms P90 in a third-party test. [S34]

**Orchestration**
- **LiveKit Cloud.** Agent session $0.01/min. Build plan has 1,000 free minutes and 5 concurrent sessions; Ship 20; Scale 50–600. Third-party SIP $0.02/min per a community post. Per-second billing. [S35]
- **LiveKit Agents for Node.** `@livekit/agents-plugin-anthropic`, turn detector, telephony noise model. [S36]
- **Pipecat Cloud.** $0.01 per active session minute (Daily); PSTN about $0.018/min (third-party). [S37] Pipecat is Python-first, which is a weaker fit for a Node team (my judgement).

### (c) Claude as the reasoning model

- **Claude Haiku 5.5:** $0.10 input / $0.50 output per million tokens. Rough voice usage (20k input tokens a minute, mostly cached, plus 300 output) costs **at most about $0.002/min**.
- **Claude Sonnet 5.5:** $2 / $10 per million tokens. About **$0.01/min** with good prompt caching, **$0.045** without.

These prices come from Anthropic's API reference cached 2026-11-03 and are **unverified** today; the token assumptions are mine. Two Claude-specific points to plan for:
- Claude Opus 5.5 and Sonnet 5.5 reject forced `tool_choice`. LiveKit's plugin release notes mention this. Design tools around `auto` plus strict schemas.
- Measure time to first token on real calls. Voice needs a fast first token, which is why Haiku 5.5 is the likely default.

---

## 4. Cost worked examples

### Assumptions (all unverified)

- Inbound calls on local US numbers.
- 1,000 min/month is about 10 clients; 10,000 min/month is about 50 clients. One number per client.
- Agent speaks about 45% of the time, which scales TTS cost.
- LLM is Claude Haiku 5.5-class (about $0.002/min) where Claude is possible.
- Twilio inbound $0.0085/min and $1.15 per number per month, unless the platform supplies numbers.
- Excluded: taxes, SMS, A2P fees, engineering time, HIPAA add-ons and your own hosting.

### Per-minute build-up

| Stack | Platform | Telephony | STT | TTS | LLM | **≈ $/min** |
|---|---|---|---|---|---|---|
| Retell (Retell number, Claude Haiku-class) | 0.055 | 0.015 | incl. | 0.015 | ~0.006 (Retell list, assumed) | **0.091** (Retell's GPT example: 0.125) |
| Vapi Core (BYO Claude key, Deepgram Flux, Cartesia, Twilio) | 0.05 | 0.0085 | 0.0077 | ~0.015–0.03 | 0.002 | **0.083–0.098** + $29/mo |
| ElevenLabs Agents (Twilio, Claude) | 0.08 | 0.0085 | incl. | incl. | 0.002 | **0.091** + plan |
| Bland Start | 0.14 (bundled) | 0.0085 | incl. | incl. | own model | **0.149** |
| Synthflow Agency (old tier) | $1,400/mo for 6k min, then 0.12 | ? | incl. | incl. | own/OpenAI | effective **0.19–1.40** |
| DIY LiveKit + Telnyx + Deepgram Flux + Cartesia + Claude | 0.01 (+0.02 SIP, community figure) | 0.0032 | 0.0077 | ~0.015 | 0.002 | **0.058** + plan fee |
| Deepgram Voice Agent (BYO LLM) + Twilio + Claude | 0.065 | 0.0085 | incl. | incl. | 0.002 | **0.076** |

### Monthly totals (rounded; numbers added at $1.15 each where you supply them)

| Stack | 1,000 min (10 numbers) | 10,000 min (50 numbers) |
|---|---|---|
| Retell | $91–125 + numbers (Retell price ?, about $10–20) ≈ **$100–145** | $910–1,250 + numbers ≈ **$970–1,320** |
| Vapi Core | $83–98 + $29 + $11.50 ≈ **$125–140** | $830–980 + $29 + $57.50 ≈ **$915–1,065**. If Pro is needed for organizations: $999 minimum, so ≈ **$1,830–1,980**. HIPAA add-on +$2,000/mo. |
| ElevenLabs Agents | $91 + $11.50 + plan (?) ≈ **$105 + plan** | $910 + $57.50 + plan ≈ **$970 + plan** |
| Bland Start / Build | Start: $149 + $11.50 ≈ **$160** | Start ≈ **$1,545**; Build $1,200 + $299 + $85 + $57.50 ≈ **$1,640** |
| Synthflow Agency (old tier) | **$1,400** (minimum) | $1,400 + 4,000 × $0.12 = **$1,880** |
| DIY LiveKit stack | $58 + Telnyx numbers $10 + LiveKit plan (?) ≈ **$70 + plan** (within LiveKit free allowances it may be lower) | $580 + $50 + plan ≈ **$630 + plan** + engineering |
| Deepgram Voice Agent + Twilio | $76 + $11.50 ≈ **$88** | $760 + $57.50 ≈ **$818** |

**What this means for pricing to clients.** At about $0.09–0.13/min on turnkey platforms, a client using 100 min/month costs about $9–13 in usage. Fixed fees (Vapi Pro, HIPAA add-ons, Synthflow) dominate at small scale. Retell's free BAA and pure usage pricing suit a pilot with few clinics.

---

## 5. Recommendation detail and trade-offs

- **Retell first.** It has the fewest fixed costs and the strongest clinic-ready compliance (free BAA, retention controls), and it covers every CRM-integration need (signed webhooks, Node SDK, transfer, SMS). Its multi-tenant gaps don't matter because your CRM is the tenant layer.
- **Vapi second, as the fallback and benchmark.** It is more configurable (bring any STT/TTS, Claude via your own key or Bedrock), but HIPAA costs reportedly $2,000/mo and its plans change often.
- **DIY (LiveKit Node) as phase 2.** Move once volume passes roughly 20–30k min/month, or once a vendor's lock-in or pricing becomes a problem. The adapter below makes that switch a configuration change per client.

---

## 6. How it plugs into a provider-adapter interface

One reusable connector serves all clients. Per-client data lives in Postgres and holds non-secret config only. Secrets are referenced by **env-var name**, never stored as values.

```ts
// packages/voice/src/types.ts (sketch)
export type VoiceProviderId = 'fixture' | 'retell' | 'vapi' | 'elevenlabs' | 'livekit';

export interface ClientVoiceConfig {          // row in voice_client_config (non-secret)
  clientId: string;
  provider: VoiceProviderId;
  providerAgentId?: string;                    // set after provisioning
  phoneNumberE164?: string;                    // one number per client
  numberSource: 'provider' | 'twilio_subaccount' | 'telnyx' | 'ported';
  timezone: string;
  businessHours: WeeklyHours;
  transfer: { mode: 'cold' | 'warm'; targetE164?: string; sipUri?: string };
  recording: { enabled: boolean; disclosureText: string; retentionDays: number }; // set per OT-LEGAL-02
  hipaa: boolean;                              // forces BAA-covered vendors/models only
  llm: { vendor: 'anthropic'; model: string }; // e.g. claude-haiku-5-5
  promptTemplateId: string;                    // prompt lives in our DB (exportable, no lock-in)
}

export interface ProviderSecrets {             // names only; values come from process.env
  apiKeyEnv: string;                           // e.g. 'VOICE_RETELL_API_KEY'
  webhookSecretEnv: string;                    // e.g. 'VOICE_RETELL_WEBHOOK_SECRET'
}

export interface VoiceProviderAdapter {
  id: VoiceProviderId;
  provisionAgent(cfg: ClientVoiceConfig, prompt: string, tools: ToolSpec[]): Promise<{ providerAgentId: string }>;
  updateAgent(cfg: ClientVoiceConfig, prompt: string, tools: ToolSpec[]): Promise<void>;
  attachNumber(cfg: ClientVoiceConfig): Promise<{ phoneNumberE164: string }>;
  verifyWebhook(rawBody: Buffer, headers: Record<string, string>): boolean; // HMAC, raw body, timestamp window
  parseEvent(rawBody: Buffer): NormalizedVoiceEvent;                      // provider payload -> our event
  answerToolCall(evt: ToolCallEvent, result: ToolResult): unknown;        // provider-specific response shape
  transfer?(callId: string, target: ClientVoiceConfig['transfer']): Promise<void>;
  deleteCallData?(callId: string): Promise<void>;                          // retention/erasure requests
}

export type NormalizedVoiceEvent =
  | { type: 'call.started'; clientId: string; callId: string; from: string; to: string }
  | { type: 'tool.call'; clientId: string; callId: string; toolCallId: string; name: CrmTool; args: unknown }
  | { type: 'call.ended'; clientId: string; callId: string; durationSec: number; endedReason: string }
  | { type: 'call.analyzed'; clientId: string; callId: string; transcript: Turn[]; summary?: string; recordingUrl?: string; costUsd?: number };

export type CrmTool = 'lookup_client' | 'check_availability' | 'book_appointment' | 'create_lead' | 'take_message' | 'transfer_to_human';
```

**Flow**
1. One webhook route per provider: `POST /webhooks/voice/:provider`.
2. Verify the signature against the raw body.
3. Resolve the tenant using the called number, or the provider agent's metadata `clientId`.
4. Call `parseEvent`.
5. Write to `voice_calls`, `voice_events` and `voice_transcripts` in your Postgres, so data is exportable and you own it.
6. Dispatch tool calls to the same CRM services the UI uses, with idempotency keys of `callId` plus `toolCallId`.

**Fixture-first**
- The `fixture` adapter replays stored JSON payloads (one per event type per provider) through the same pipeline.
- Contract tests assert identical `NormalizedVoiceEvent` output from Retell- and Vapi-shaped fixtures.
- No account is needed until the pilot.

**Per-client billing**
- Record `durationSec` and the provider cost on each call.
- Roll these up per `clientId` in your billing, independent of any vendor sub-account feature.

**Switching provider**
- Change `provider` for one client, re-run `provisionAgent` and `attachNumber`, then re-point or port the number.
- Prompts and tools stay in your database.

---

## 7. Risks and open questions

**For counsel (OT-LEGAL-02)**
1. **Recording consent.** Some states require all-party consent; sources disagree on whether it is about 11 or 13 states. Questions for counsel:
   - Is an opening disclosure ("this call is recorded and answered by an AI assistant") enough for inbound calls in every state the clients serve?
   - Must recording be off by default in all-party states?
   - Does storing transcripts without audio change the analysis? [S38, **unverified**]
2. **AI disclosure.** State AI-disclosure laws (e.g. Maine, per one source). The FCC's 2024 ruling treats AI voices as "artificial" under the TCPA, which matters for any **outbound** follow-up calls. A claimed June 2026 FCC ruling is **unverified**. [S38]
3. **HIPAA for clinic clients.** Questions for counsel:
   - Is Made by Marq a business associate, and who signs BAAs with whom (clinic → MbM → vendor, as a sub-BA chain)?
   - Do Retell's free BAA and Twilio's Editions requirement satisfy this?
   - Must clinic clients use Claude via a BAA-covered path? Anthropic first-party BAA eligibility was not checked; the claude-api reference notes Managed Agents is not BAA-eligible. This is **unverified** for the Messages API.
4. **Retention and erasure.** What default retention applies per vertical? Does the right to delete reach copies held by the vendor? Retell offers per-agent retention; Vapi's raw retention is 180 days on Pro.
5. **SMS follow-up.** A2P 10DLC brand and campaign registration per client:
   - Twilio fees: brand $4.50 plus $41.50 vetting; campaign vetting $15; $1.50–10 per month per campaign. [S39, **unverified**]
   - Can MbM register one campaign as an ISV, or must each client be its own brand? This is an open question.

**Vendor and operational risks**
6. **Pricing instability.** Vapi (Success Packages, late 2026), Synthflow (white-label moved to enterprise), Bland (Dec 2025 change) and Ultravox (acquired by Inworld) all changed pricing recently. Lock nothing in without a written quote.
7. **Latency is unproven.** Vendor numbers aren't comparable, and independent medians run 1.3–3.8 s on some boards. [S10] The pilot should measure end-of-speech to first audio on real PSTN calls, with Claude Haiku 5.5 and Sonnet 5.5.
8. **Number ownership.** Buy numbers in **your own** Twilio or Telnyx (sub)accounts and import them into the voice platform. That keeps porting and A2P under your control and limits lock-in. Vapi says a number can belong to only one org. Retell SMS doesn't support Telnyx numbers.
9. **STIR/SHAKEN.** Attestation is handled by the carrier that originates outbound calls. No vendor-specific facts were found; this is a gap to verify (Twilio Trust Hub, Telnyx).
10. **Concurrency spikes** at busy clinics. Size the line limit to peak simultaneous calls across all clients, not to the average.

**Open questions for the owner**
- Approve allowing the vendor hosts listed in section 9 (OT-NET-01), so these figures can be verified.
- Will any client be a HIPAA covered entity in the pilot? If not, defer HIPAA add-ons.
- Is outbound calling in scope, or only inbound answering? Outbound raises the TCPA burden.
- Should clients keep their existing numbers (call forwarding vs porting)? Call forwarding is simplest for a pilot.

---

## 8. What I could not determine

- Vapi Node SDK and webhook signing spec (only an example).
- Bland webhooks and sub-accounts.
- ElevenLabs plan fees and concurrency.
- Retell number price and porting process.
- STIR/SHAKEN specifics per vendor.
- Whether Anthropic's Messages API has BAA coverage for this use.
- ElevenLabs Flash TTS price.

---

## 9. Sources and fact register

**Every source below was read only through web-search result summaries on 2026-12-10, and every fact is unverified.** Direct fetch failed for vapi.ai, retellai.com, bland.ai, synthflow.ai, docs.vapi.ai, telnyx.com and twilio.com (DNS blocked). Hosts to allow for verification: vapi.ai, docs.vapi.ai, retellai.com, docs.retellai.com, elevenlabs.io, bland.ai, synthflow.ai, docs.synthflow.ai, twilio.com, telnyx.com, developers.telnyx.com, signalwire.com, livekit.io, docs.livekit.io, deepgram.com, cartesia.ai, daily.co, developers.openai.com, ultravox.ai, ftc.gov.

| ID | Source URL (as cited in search results) | Read | Facts used (all **unverified**) |
|---|---|---|---|
| S1 | https://www.activepieces.com/blog/vapi-pricing-2026-the-real-cost-per-minute ; https://www.cekura.ai/blogs/vapi-ai-pricing ; https://www.developersdigest.tech/voice-agents/vapi | 2026-12-10 | Vapi $0.05/min base; possible tier change (3rd party) |
| S2 | https://retellai.com/pricing ; https://www.retellai.com/learn/how-usage-based-pricing-works-for-ai-voice-agent-platforms | 2026-12-10 | Retell $0.055 engine, $0.07–0.31 total, $0.015 telephony, TTS/LLM ranges, Claude listed, 20 concurrency, $8/line, burst $0.10 |
| S3 | https://community.retellai.com/t/average-cost-per-minute-for-ai-voice-agents-built-on-retell/3118 | 2026-12-10 | Typical $0.12–0.14/min (community) |
| S4 | https://docs.retellai.com/general/compliance ; https://www.retellai.com/learn/hipaa-compliance-for-ai-phone-agents-what-healthcare-teams-need-to-know | 2026-12-10 | SOC 2 I/II, free self-signed BAA, ZDR with subprocessors, retention 1 day–2 years, PII option, 10-min recording link |
| S5 | https://docs.retellai.com/build/single-multi-prompt/transfer-call ; https://docs.retellai.com/build/conversation-flow/call-transfer-node | 2026-12-10 | Cold, warm and agentic warm transfer; SIP methods; caller-ID support |
| S6 | https://docs.retellai.com/integrate-llm/integrate-function-calling | 2026-12-10 | Custom LLM function calling |
| S7 | https://docs.retellai.com/features/secure-webhook ; https://hookdeck.com/webhooks/platforms/guide-to-retell-webhooks-features-and-best-practices | 2026-12-10 | HMAC `x-retell-signature`, `retell-sdk`, `call_analyzed` |
| S8 | https://docs.retellai.com/deploy/enable-sms ; https://www.retellai.com/blog/outbound-voice-ai-phone-number-checklist | 2026-12-10 | SMS rules, $20/mo + $0.01, branded caller ID |
| S9 | https://www.retellai.com/blog/running-voice-ai-for-clients ; https://www.retellai.com/use-cases/white-label-ai-voice-agents | 2026-12-10 | No workspace API; widget white-label only |
| S10 | https://www.retellai.com/learn/voice-ai-latency-benchmarks-comparing-real-time-response-performance ; https://telnyx.com/resources/voice-ai-agents-compared-latency ; https://github.com/openbenchmarks-labs/voice-agent-latency | 2026-12-10 | Retell ~600 ms (vendor); independent medians 1.27–3.76 s; competitor claim |
| S11 | https://vapi.ai/pricing ; https://docs.vapi.ai/enterprise/plans | 2026-12-10 | Core $29, 10 lines; Pro 10% / $999 min, 30 lines, 10 orgs, 180-day retention; $10/line; HIPAA $2,000/mo |
| S12 | https://support.vapi.ai/t/28564114/how-hippa-pricing-works | 2026-12-10 | Conflicting HIPAA-fee claim (forum) |
| S13 | https://docs.vapi.ai/providers/model/anthropic ; https://docs.vapi.ai/whats-new ; https://docs.vapi.ai/providers/model/anthropic-bedrock | 2026-12-10 | Claude model list, haiku-5-5, Bedrock, BYOK |
| S14 | https://docs.vapi.ai/faq ; https://docs.vapi.ai/security-and-privacy/data-flow ; https://vapi.ai/ | 2026-12-10 | SOC 2 II, HIPAA, EU on Premier only, ~800 ms vs <500 ms |
| S15 | https://docs.vapi.ai/assistants/examples/support-escalation ; https://docs.vapi.ai/tools ; https://docs.vapi.ai/calls/call-dynamic-transfers | 2026-12-10 | Tool webhooks, transfer tool, warm modes, controlUrl, HMAC example |
| S16 | https://docs.vapi.ai/api-reference/phone-numbers/import-twilio-number ; https://support.vapi.ai/t/30411395/connect-voice-agent-and-twilio-at-scale | 2026-12-10 | Per-number import, one org per number, no bulk import |
| S17 | https://elevenlabs.io/pricing/agents ; https://elevenlabs.io/blog/ai-voice-agent-pricing-guide | 2026-12-10 | $0.08/min, burst $0.16, LLM/telephony at cost, BAA Enterprise (conflicting), SMS price conflict |
| S18 | https://elevenlabs.io/docs/eleven-agents/workflows/post-call-webhooks ; https://elevenlabs.io/docs/eleven-agents/phone-numbers/twilio-integration/custom-llm-integration ; https://elevenlabs.io/blog/unpacking-elevenagents-orchestration-engine | 2026-12-10 | HMAC `ElevenLabs-Signature`, Anthropic models, <100 ms overhead |
| S19 | https://www.bland.ai/blog/voice-ai-platform-pricing-comparison-2026 ; https://www.bland.ai/compare/best-voice-ai-high-call-volume | 2026-12-10 | $0.14 / $0.12 + $299, transfer rates, concurrency 10/50 |
| S20 | https://www.bland.ai/ ; https://www.bland.ai/ai-information ; https://www.bland.ai/industries/healthcare | 2026-12-10 | Self-hosted models, SOC 2 II, BAA Enterprise |
| S21 | https://blog.synthflow.ai/unveiling-synthflow-ais-agency-plan-a-deep-dive/ ; https://docs.synthflow.ai/subaccounts ; https://synthflow.ai/alternatives/synthflow-vs-bland-ai | 2026-12-10 | Agency $1,400, 6,000 min, $0.12, 80 concurrency; enterprise white-label from ~$30k/yr |
| S22 | https://synthflow.ai/enterprise-comparison ; https://synthflow.ai/blog/voice-api ; https://docs.synthflow.ai/limits-and-defaults | 2026-12-10 | Compliance, LLM options, concurrency per subaccount |
| S23 | https://ftc.gov/news-events/news/press-releases/2026/03/air-ai-its-owners-will-be-banned-marketing-business-opportunities-settle-ftc-charges-company-misled | 2026-12-10 | FTC settlement |
| S24 | https://ultravox.ai/pricing ; https://docs.ultravox.ai/gettingstarted/concurrency | 2026-12-10 | $0.05/min, PAYG cap 5, Pro $100, Inworld acquisition |
| S25 | https://trillet.ai/blogs/top-10-white-label-voice-ai-platforms-for-agencies-2026 ; https://stammer.ai/post/best-white-label-ai-receptionist-platforms | 2026-12-10 | Wrapper prices (vendor blogs) |
| S26 | https://www.twilio.com/en-us/voice/pricing/us | 2026-12-10 | $0.0085/min, $1.15/mo, toll-free, recording |
| S27 | https://docs-resources.prod.twilio.com/documents/architecting-for-HIPAA.pdf | 2026-12-10 | BAA, US-only voice eligibility, Editions, Secure Trunking |
| S28 | https://telnyx.com/pricing/voice-ai-agents ; https://developers.telnyx.com/internal/pages/pricing | 2026-12-10 | $0.05 engine, $0.0032 inbound, numbers $1.00 (conflicting) |
| S29 | https://telnyx.com/ai-agents/soc-2-compliance ; https://telnyx.com/resources/ai-voice-agents-for-healthcare | 2026-12-10 | Anthropic option; PHI limited to hosted models; BAA conflict |
| S30 | https://signalwire.com/pricing ; https://signalwire.com/products/ai-agent | 2026-12-10 | $0.16/min AI, transport rates |
| S31 | https://developers.openai.com/api/docs/pricing ; https://developers.openai.com/api/docs/models/gpt-realtime | 2026-12-10 | Realtime token prices, SIP support |
| S32 | https://deepgram.com/pricing | 2026-12-10 | Voice Agent $0.075 / $0.065 / $0.050 |
| S33 | https://deepgram.com/pricing ; https://www.usagepricing.com/blueprint/activity/deepgram-2026-11-16-streaming-stt-promo-returns | 2026-12-10 | Flux $0.0065 promo / $0.0077 list |
| S34 | https://www.cartesia.ai/pricing ; https://www.cartesia.ai/learn/speech-to-speech-vs-cascaded | 2026-12-10 | Credits, plans, TTFA |
| S35 | https://docs.livekit.io/deploy/admin/quotas-and-limits/ ; https://blog.livekit.io/deploy-and-scale-agents-on-livekit-cloud/ ; https://community.livekit.io/t/agent-pricing-end-to-end/608 | 2026-12-10 | $0.01/min agent, concurrency by plan, SIP $0.02 (community) |
| S36 | https://docs.livekit.io/agents/models/llm/anthropic/ ; https://docs.livekit.io/agents/logic/turns/ | 2026-12-10 | Node Anthropic plugin, turn detection, forced tool-choice note |
| S37 | https://www.daily.co/pricing/pipecat-cloud | 2026-12-10 | $0.01/min active session |
| S38 | https://www.federalregister.gov/documents/2024/09/10/2024-19028/implications-of-artificial-intelligence-technologies-on-protecting-consumers-from-unwanted-robocalls ; https://justcall.io/blog/ai-voice-agent-disclosure-laws.html ; https://cdt.org/insights/political-campaign-use-of-ai-powered-voter-outreach-highlights-regulatory-gaps/ | 2026-12-10 | FCC 2024 AI-voice/TCPA, all-party state counts, disclosure laws |
| S39 | https://support.twilio.com/hc/en-us/articles/1260803965530 ; https://www.twilio.com/docs/trust-hub/registrations/a2p-10dlc-campaign | 2026-12-10 | A2P 10DLC fees |
| S40 | Anthropic API reference bundled with the claude-api skill (cached 2026-11-03), not a public page | 2026-12-10 | Claude Haiku 5.5 $0.10/$0.50; Sonnet 5.5 $2/$10 per million tokens |

**Fact count.** About 94 discrete facts (prices, limits and capabilities) were drawn from S1–S40. **Verified: 0. Unverified: all.** The comparison scores and per-minute estimates are my own derivations from these unverified facts.
