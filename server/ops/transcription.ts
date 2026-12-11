import type { OpsConfig } from './config';
import { namedFlagOn } from './config';
import { sha256hex } from './crypto';
import { ProviderError } from './providers';

// Transcription provider abstraction for voice delegation (MB-14.4).
//
// The speech vendor is the owner's decision (OT-VOICE-01). Everything here
// works without one: the default is a deterministic FIXTURE that returns a
// transcript from a map keyed by the audio's SHA-256, or a transcript the
// person typed for a test recording. It never guesses words from audio.
//
// Live adapters below are SKELETONS. They are built only when ALL of these
// hold: provider mode is not "fixture", the environment is not "test",
// OPS_FLAG_VOICE_TRANSCRIPTION is on, OPS_VOICE_TRANSCRIPTION_PROVIDER names
// the vendor, and that vendor's key variable is set. Their request and
// response shapes are taken from public docs and are UNVERIFIED against a
// live account; they are covered only by tests with a stubbed fetch.

export const AUDIO_MIMES = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav'] as const;
export type AudioMime = (typeof AUDIO_MIMES)[number];
export const MAX_AUDIO_BYTES = 5_000_000;
export const MAX_TEST_TRANSCRIPT = 8000;

/** The declared type must match the file's own first bytes. */
export function sniffAudio(body: Buffer): AudioMime | null {
  if (body.length >= 12 && body.subarray(0, 4).toString('latin1') === 'RIFF' && body.subarray(8, 12).toString('latin1') === 'WAVE') return 'audio/wav';
  if (body.length >= 4 && body.subarray(0, 4).toString('latin1') === 'OggS') return 'audio/ogg';
  if (body.length >= 12 && body.subarray(4, 8).toString('latin1') === 'ftyp') return 'audio/mp4';
  // EBML header; the DocType inside the first bytes must say "webm".
  if (body.length >= 4 && body[0] === 0x1a && body[1] === 0x45 && body[2] === 0xdf && body[3] === 0xa3 && body.subarray(0, 64).toString('latin1').includes('webm')) return 'audio/webm';
  return null;
}

/** Exact duration of a PCM WAV file from its header, or null. */
export function wavDurationSec(body: Buffer): number | null {
  if (sniffAudio(body) !== 'audio/wav') return null;
  let off = 12;
  let byteRate = 0;
  while (off + 8 <= body.length) {
    const id = body.subarray(off, off + 4).toString('latin1');
    const size = body.readUInt32LE(off + 4);
    if (id === 'fmt ' && off + 16 <= body.length) byteRate = body.readUInt32LE(off + 8 + 8);
    if (id === 'data') return byteRate > 0 ? Math.round((Math.min(size, body.length - off - 8) / byteRate) * 100) / 100 : null;
    off += 8 + size + (size % 2);
  }
  return null;
}

/** A silent mono 8 kHz 16-bit PCM WAV of `seconds` (used by tests and the
 *  fixture map; carries no speech). */
export function silentWav(seconds: number, tag = 0): Buffer {
  const rate = 8000;
  const samples = Math.round(seconds * rate);
  const data = Buffer.alloc(samples * 2);
  // A tag in the first sample makes distinct files with the same length.
  data.writeInt16LE(tag & 0x7fff, 0);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8, 'latin1');
  h.write('fmt ', 12, 'latin1'); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36, 'latin1'); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

export interface TranscriptSegment { text: string; startSec: number | null; endSec: number | null; confidence: number | null }
export interface Transcript {
  text: string;
  segments: TranscriptSegment[];
  language: string | null;
  /** 0..1, or null when the provider did not measure it. */
  confidence: number | null;
  durationSec: number | null;
  /** Estimated cost in minor units (USD cents), or null when unknown. */
  costMinor: number | null;
  costBasis: string;
  source: 'fixture_map' | 'test_transcript' | 'provider';
  model: string | null;
}
export interface TranscribeInput { audio: Buffer; mime: AudioMime; sha256: string; durationSec: number | null; languageHint?: string | null; testTranscript?: string | null }
export interface TranscriptionProvider {
  readonly name: string;
  readonly live: boolean;
  transcribe(i: TranscribeInput): Promise<Transcript>;
}

// ── Price table (UNVERIFIED) ────────────────────────────────────────────
// Batch speech-to-text list prices per audio minute, in USD. Only figures
// that appear in docs/crm/research/voice-receptionist.md are filled in, and
// that research marks every vendor fact unverified. null = not researched.
export const PRICE_TABLE: Record<string, { usdPerMinute: number | null; note: string }> = {
  fixture: { usdPerMinute: 0, note: 'Test provider: no vendor is called and nothing is spent.' },
  deepgram: { usdPerMinute: 0.0077, note: 'Deepgram list price from the voice research (streaming STT, unverified; batch pricing not checked).' },
  openai: { usdPerMinute: null, note: 'Not researched: price unknown until the owner checks the vendor page.' },
  assemblyai: { usdPerMinute: null, note: 'Not researched: price unknown until the owner checks the vendor page.' },
};

/** Cost estimate in cents (rounded up to a whole cent), or null. */
export function estimateCost(provider: string, durationSec: number | null): { costMinor: number | null; basis: string } {
  const p = PRICE_TABLE[provider];
  if (!p) return { costMinor: null, basis: 'No price on file for this provider.' };
  if (p.usdPerMinute === null) return { costMinor: null, basis: p.note };
  if (durationSec === null) return { costMinor: null, basis: `Duration unknown, so no estimate. ${p.note}` };
  const cents = p.usdPerMinute === 0 ? 0 : Math.ceil((durationSec / 60) * p.usdPerMinute * 100);
  return { costMinor: cents, basis: `${(durationSec / 60).toFixed(2)} min × $${p.usdPerMinute}/min (unverified). ${p.note}` };
}

/** Rough sentence segments for a transcript without timings. */
export function sentenceSegments(text: string, confidence: number | null = null): TranscriptSegment[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean).map((s) => ({ text: s, startSec: null, endSec: null, confidence }));
}

// ── Fixture ─────────────────────────────────────────────────────────────
export interface FixtureEntry { text: string; language?: string; confidence?: number; durationSec?: number; segments?: TranscriptSegment[] }
const FIXTURE_MAP = new Map<string, FixtureEntry>();

/** Registers a known transcript for an exact audio file (by SHA-256). */
export function registerFixtureTranscript(audioSha256: string, entry: FixtureEntry) { FIXTURE_MAP.set(audioSha256, entry); }

/** A deterministic sample: 3 seconds of silence with tag 1 maps to this
 *  synthetic instruction set. Used by tests; it is not shown as real data. */
export const SAMPLE_AUDIO = () => silentWav(3, 1);
export const SAMPLE_TRANSCRIPT = 'Have Dana draft the homepage copy for Brightside Wellness by Friday. Ask the SEO agent to review keywords for Brightside Wellness next week. The weather was nice today.';
registerFixtureTranscript(sha256hex(SAMPLE_AUDIO()), { text: SAMPLE_TRANSCRIPT, language: 'en', confidence: 0.98 });

export function fixtureTranscriber(): TranscriptionProvider {
  return {
    name: 'fixture',
    live: false,
    async transcribe(i) {
      const known = FIXTURE_MAP.get(i.sha256);
      if (known) {
        const durationSec = known.durationSec ?? i.durationSec;
        const cost = estimateCost('fixture', durationSec);
        return { text: known.text, segments: known.segments ?? sentenceSegments(known.text, known.confidence ?? null), language: known.language ?? 'en', confidence: known.confidence ?? null,
          durationSec, costMinor: cost.costMinor, costBasis: cost.basis, source: 'fixture_map', model: 'fixture-transcriber-v1' };
      }
      const typed = i.testTranscript?.trim();
      if (typed) {
        const cost = estimateCost('fixture', i.durationSec);
        // A typed transcript has no measured confidence or language.
        return { text: typed.slice(0, MAX_TEST_TRANSCRIPT), segments: sentenceSegments(typed.slice(0, MAX_TEST_TRANSCRIPT)), language: i.languageHint ?? null, confidence: null,
          durationSec: i.durationSec, costMinor: cost.costMinor, costBasis: cost.basis, source: 'test_transcript', model: 'fixture-transcriber-v1' };
      }
      throw new ProviderError('transcription', false, 'The test transcription provider does not know this audio. No speech vendor is configured (OT-VOICE-01), so type what you said in "Test transcript" and send it again.');
    },
  };
}

// ── Live adapter skeletons (UNVERIFIED; never constructed in tests) ─────
export const LIVE_VENDORS = ['deepgram', 'openai', 'assemblyai'] as const;
export type LiveVendor = (typeof LIVE_VENDORS)[number];
export const VENDOR_KEY_ENV: Record<LiveVendor, string> = { deepgram: 'OPS_DEEPGRAM_API_KEY', openai: 'OPS_OPENAI_API_KEY', assemblyai: 'OPS_ASSEMBLYAI_API_KEY' };

const post = async (fetchImpl: typeof fetch, url: string, init: RequestInit, vendor: string) => {
  let res: Response;
  try {
    res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new ProviderError('transcription', true, `${vendor} unreachable`, true);
  }
  if (res.status >= 500 || res.status === 429) throw new ProviderError('transcription', true, `${vendor} ${res.status}`);
  if (!res.ok) throw new ProviderError('transcription', false, `${vendor} rejected the audio (${res.status})`);
  return res.json() as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
};

/** Deepgram pre-recorded API (shape from public docs; UNVERIFIED). */
export function deepgramTranscriber(apiKey: string, fetchImpl: typeof fetch): TranscriptionProvider {
  return {
    name: 'deepgram', live: true,
    async transcribe(i) {
      const j = await post(fetchImpl, 'https://api.deepgram.com/v1/listen?smart_format=true&detect_language=true', { method: 'POST', headers: { Authorization: `Token ${apiKey}`, 'Content-Type': i.mime }, body: new Uint8Array(i.audio) }, 'deepgram');
      const alt = j?.results?.channels?.[0]?.alternatives?.[0];
      if (!alt || typeof alt.transcript !== 'string') throw new ProviderError('transcription', false, 'deepgram returned no transcript');
      const durationSec = typeof j?.metadata?.duration === 'number' ? j.metadata.duration : i.durationSec;
      const cost = estimateCost('deepgram', durationSec);
      const paragraphs = alt.paragraphs?.paragraphs?.flatMap((p: any) => p.sentences ?? []) ?? []; // eslint-disable-line @typescript-eslint/no-explicit-any
      return {
        text: alt.transcript, language: j?.results?.channels?.[0]?.detected_language ?? null, confidence: typeof alt.confidence === 'number' ? alt.confidence : null, durationSec,
        segments: paragraphs.length ? paragraphs.map((s: any) => ({ text: String(s.text), startSec: s.start ?? null, endSec: s.end ?? null, confidence: null })) : sentenceSegments(alt.transcript), // eslint-disable-line @typescript-eslint/no-explicit-any
        costMinor: cost.costMinor, costBasis: cost.basis, source: 'provider', model: 'deepgram (model chosen by vendor default)',
      };
    },
  };
}

/** OpenAI audio transcription (multipart; shape from public docs; UNVERIFIED). */
export function openaiTranscriber(apiKey: string, fetchImpl: typeof fetch): TranscriptionProvider {
  return {
    name: 'openai', live: true,
    async transcribe(i) {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(i.audio)], { type: i.mime }), `audio.${i.mime.split('/')[1]}`);
      form.append('model', 'whisper-1');
      form.append('response_format', 'verbose_json');
      const j = await post(fetchImpl, 'https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form }, 'openai');
      if (typeof j?.text !== 'string') throw new ProviderError('transcription', false, 'openai returned no transcript');
      const durationSec = typeof j.duration === 'number' ? j.duration : i.durationSec;
      const cost = estimateCost('openai', durationSec);
      const segs = Array.isArray(j.segments) ? j.segments.map((s: any) => ({ text: String(s.text).trim(), startSec: s.start ?? null, endSec: s.end ?? null, confidence: null })) : sentenceSegments(j.text); // eslint-disable-line @typescript-eslint/no-explicit-any
      return { text: j.text, segments: segs, language: j.language ?? null, confidence: null, durationSec, costMinor: cost.costMinor, costBasis: cost.basis, source: 'provider', model: 'whisper-1' };
    },
  };
}

/** AssemblyAI needs an upload, a job and polling; not written yet. The
 *  skeleton refuses clearly instead of pretending. */
export function assemblyaiTranscriber(): TranscriptionProvider {
  return {
    name: 'assemblyai', live: true,
    async transcribe() { throw new ProviderError('transcription', false, 'The AssemblyAI adapter is a skeleton (upload + poll not written). Choose another vendor or finish the adapter.'); },
  };
}

export interface TranscriberChoice { provider: TranscriptionProvider; configured: boolean; reason: string }

/** Picks the transcriber. Fixture unless every live condition holds. */
export function selectTranscriber(cfg: Pick<OpsConfig, 'providerMode' | 'environment' | 'namedFlags'>, env: Record<string, string | undefined> = process.env, fetchImpl: typeof fetch = globalThis.fetch): TranscriberChoice {
  const fx = fixtureTranscriber();
  const want = (env.OPS_VOICE_TRANSCRIPTION_PROVIDER ?? '').trim().toLowerCase();
  if (cfg.environment === 'test') return { provider: fx, configured: false, reason: 'Tests always use the test transcription provider.' };
  if (cfg.providerMode === 'fixture') return { provider: fx, configured: false, reason: 'Provider mode is "fixture", so the test transcription provider is used.' };
  if (!namedFlagOn(cfg, 'OPS_FLAG_VOICE_TRANSCRIPTION')) return { provider: fx, configured: false, reason: 'OPS_FLAG_VOICE_TRANSCRIPTION is off. The speech vendor is the owner\'s choice (OT-VOICE-01).' };
  if (!(LIVE_VENDORS as readonly string[]).includes(want)) return { provider: fx, configured: false, reason: 'OPS_VOICE_TRANSCRIPTION_PROVIDER does not name a supported vendor (deepgram, openai, assemblyai).' };
  const vendor = want as LiveVendor;
  const keyValue = env[VENDOR_KEY_ENV[vendor]];
  if (!keyValue) return { provider: fx, configured: false, reason: `${VENDOR_KEY_ENV[vendor]} is not set.` };
  const provider = vendor === 'deepgram' ? deepgramTranscriber(keyValue, fetchImpl) : vendor === 'openai' ? openaiTranscriber(keyValue, fetchImpl) : assemblyaiTranscriber();
  return { provider, configured: true, reason: `Live ${vendor} adapter (unverified against a live account).` };
}
