// Copied from docs/crm/research/voice-receptionist.md §2 (prepared 2026-12-10).
// EVERY value is UNVERIFIED: it comes from web search summaries; no vendor page
// was opened (OT-NET-01). Scores 1 (poor) to 5 (strong); "?" = no data.
// No provider is chosen (decision D-37 open).
export const VOICE_COMPARISON = {
  "source": "docs/crm/research/voice-receptionist.md §2",
  "preparedOn": "2026-12-10",
  "verified": false,
  "candidates": [
    "Retell AI",
    "Vapi",
    "ElevenLabs Agents",
    "Bland",
    "Synthflow",
    "DIY: LiveKit + Telnyx/Twilio + Deepgram + Cartesia + Claude",
    "DIY alt: Deepgram Voice Agent API + Twilio + Claude",
    "DIY alt: OpenAI Realtime + SIP"
  ],
  "rows": [
    {
      "criterion": "1 Voice quality",
      "values": [
        "4 (choice of ElevenLabs, Cartesia and others)",
        "4 (bring any TTS)",
        "5 (in-house TTS)",
        "3 (own TTS)",
        "3",
        "4 (Cartesia or ElevenLabs)",
        "4",
        "4 (speech-to-speech)"
      ]
    },
    {
      "criterion": "2 Latency (published)",
      "values": [
        "3: about 600 ms server-side (vendor); a competitor's test rated it slowest",
        "3: \"<500 ms\" on the homepage, \"~800 ms\" in the FAQ; community reports Claude slower",
        "4: orchestration overhead under 100 ms (vendor)",
        "?",
        "3: \"<500 ms\" transport only (vendor)",
        "4: you tune it; Cartesia TTFA under 90 ms (vendor)",
        "4",
        "5 (single model)"
      ]
    },
    {
      "criterion": "3 API: tools, webhooks, transcripts, recordings",
      "values": [
        "5",
        "5",
        "4",
        "3 (?)",
        "3",
        "5 (you build it)",
        "4",
        "3"
      ]
    },
    {
      "criterion": "4 Cost per min all-in (est.)",
      "values": [
        "3: about $0.09–0.13",
        "3: about $0.10–0.12 plus plan",
        "4: about $0.09 plus plan",
        "2: about $0.13–0.15",
        "2: $1,400/mo for 6k min, $0.12 over (old tier)",
        "5: about $0.065–0.075",
        "4: about $0.076",
        "3: about $0.03–0.07 plus telephony (rough)"
      ]
    },
    {
      "criterion": "5 Concurrency",
      "values": [
        "4: 20 included, $8/line/mo, burst $0.10/min",
        "3: Core 10, Pro 30, $10/line/mo",
        "?",
        "3: Start 10, Build 50",
        "3: 80 on Agency (old)",
        "3: LiveKit Build 5, Ship 20, Scale 50–600",
        "?",
        "?"
      ]
    },
    {
      "criterion": "6 Multi-tenant / white-label",
      "values": [
        "2: no workspace API; widget token only",
        "3: organizations (Pro includes 10); per-number import",
        "?",
        "2",
        "4: subaccounts (but enterprise)",
        "5: yours",
        "5: yours",
        "5: yours"
      ]
    },
    {
      "criterion": "7 Human transfer",
      "values": [
        "5: cold, warm and agentic warm over SIP REFER/INVITE",
        "5: transfer tool, warm modes, SIP URI, live control URL",
        "3 (?)",
        "3: transfer billed per minute",
        "3 (?)",
        "4: LiveKit SIP transfer (build it)",
        "3 (?)",
        "2"
      ]
    },
    {
      "criterion": "8 Node/TS + webhook signing",
      "values": [
        "5: `retell-sdk`, `x-retell-signature` HMAC",
        "4: HMAC `x-vapi-signature` in docs example; SDK not checked",
        "4: `ElevenLabs-Signature` HMAC; SDK verifies",
        "?",
        "?",
        "5: `@livekit/agents` + Anthropic plugin",
        "3",
        "4"
      ]
    },
    {
      "criterion": "9 Compliance",
      "values": [
        "5: SOC 2 I/II, free self-serve BAA, per-agent retention",
        "3: SOC 2 II; HIPAA add-on $2,000/mo (conflicting); EU only on Premier",
        "3: BAA Enterprise (conflicting)",
        "3: SOC 2 II; BAA Enterprise",
        "4: SOC 2 II, ISO, BAA with HIPAA setting",
        "3: assemble BAAs (Twilio BAA needs Editions)",
        "3",
        "3"
      ]
    },
    {
      "criterion": "10 Numbers, SMS, A2P, STIR/SHAKEN",
      "values": [
        "4: Retell numbers, SMS $20/no/mo + $0.01, A2P, branded caller ID",
        "3: own numbers or imported Twilio; no bulk import",
        "3: SIP/Twilio",
        "3",
        "3",
        "4: carrier-native (Telnyx/Twilio Trust Hub)",
        "4",
        "3"
      ]
    },
    {
      "criterion": "11 Vendor risk / lock-in",
      "values": [
        "3: funded, fast-moving; prompts exportable via API",
        "3: frequent pricing changes",
        "4: large vendor",
        "3",
        "2: changing tiers",
        "5: open source",
        "4",
        "4"
      ]
    },
    {
      "criterion": "Claude usable? (c)",
      "values": [
        "Yes: Claude listed on the pricing page; custom LLM also possible",
        "Yes: `anthropic` and `anthropic-bedrock` providers, BYOK",
        "Yes: Anthropic among native LLMs; custom LLM",
        "No: self-hosted models only",
        "Not found: own models + OpenAI",
        "Yes: `@livekit/agents-plugin-anthropic`",
        "Yes, probably: BYO-LLM tier (Anthropic not named)",
        "No: OpenAI model is the brain"
      ]
    }
  ]
} as const;
