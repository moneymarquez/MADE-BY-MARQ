import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import './voice.css';
import { ApiError, View, del, patch, post, put, useAction, useResource, when } from '../lib';

// Voice delegation (master brief §14, MB-14.4), opened from the AI
// workspace: speak or upload instructions → the server transcribes them
// (test provider until the owner picks a speech vendor, OT-VOICE-01) and
// proposes assignments → you edit, drop and assign every item → Delegate
// creates the tasks. Nothing is delegated without this review. Recording
// needs the owner's policy, the owner's grant and your own consent.
// Phone: full screen. Desktop: a panel alongside the conversation.

/* eslint-disable @typescript-eslint/no-explicit-any */
const newKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const DEPT: Record<string, string> = { design: 'Design', seo: 'SEO', marketing: 'Marketing', backend: 'Backend', automation: 'Automation', sales: 'Sales', operations: 'Operations', general: 'General' };
const ROLE: Record<string, string> = { owner: 'Owner', manager: 'Manager', staff: 'Team' };
const MIME_BY_EXT: Record<string, string> = { webm: 'audio/webm', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', mp4: 'audio/mp4', m4a: 'audio/mp4', wav: 'audio/wav' };
const baseMime = (t: string) => {
  const b = t.split(';')[0].trim().toLowerCase();
  return b === 'audio/x-wav' || b === 'audio/wave' ? 'audio/wav' : b === 'audio/x-m4a' ? 'audio/mp4' : b;
};
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const toBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
  r.onerror = () => reject(new Error('read'));
  r.readAsDataURL(blob);
});

function Svg({ children }: { children: ReactNode }) {
  return <svg className="ai-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;
}
const MicIcon = () => <Svg><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" /></Svg>;
const StopIcon = () => <Svg><rect x="7" y="7" width="10" height="10" rx="2" /></Svg>;
const Close = () => <Svg><path d="M6 6l12 12M18 6L6 18" /></Svg>;
const Back = () => <Svg><path d="M14.5 6l-6 6 6 6" /></Svg>;

/** Toggle switch: a button with role="switch", labelled by its text. */
function Switch({ label, help, checked, onChange, disabled }: { label: string; help?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="vd-switch-row">
      <span id={`${id}-l`} className="vd-switch-label">{label}{help ? <span id={`${id}-h`} className="ai-sub vd-block">{help}</span> : null}</span>
      <button type="button" role="switch" className="vd-switch" aria-checked={checked} aria-labelledby={`${id}-l`} aria-describedby={help ? `${id}-h` : undefined}
        aria-disabled={disabled || undefined} onClick={() => { if (!disabled) onChange(!checked); }} />
    </div>
  );
}

/** The mount: a row in the AI workspace that opens the voice panel. */
export function VoiceDelegation({ wide = false }: { wide?: boolean }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); requestAnimationFrame(() => opener.current?.focus()); };
  return (
    <>
      <div className="vd-entry">
        <button ref={opener} type="button" className="ai-row vd-open" aria-expanded={open} aria-controls="vd-panel" onClick={() => setOpen((o) => !o)}>
          <MicIcon />
          <span className="ai-text"><strong>Voice delegation</strong><span className="ai-sub">Speak instructions, review them, then delegate</span></span>
        </button>
      </div>
      {open ? <Panel wide={wide} onClose={close} /> : null}
    </>
  );
}

function Panel({ wide, onClose }: { wide: boolean; onClose: () => void }) {
  const [r, reload] = useResource<any>('/api/voice/state');
  const [noteId, setNoteId] = useState<string | null>(null);
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { head.current?.focus(); }, [noteId]);
  // Escape closes this panel first (not the whole AI workspace), unless
  // the consent dialog is open, which handles its own Escape.
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('dialog.vd-consent[open]')) return;
      e.preventDefault(); e.stopPropagation(); closeRef.current();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <section id="vd-panel" className={wide ? 'vd-panel wide' : 'vd-panel'} aria-labelledby="vd-title">
      <header className="ai-head">
        {noteId ? <button type="button" className="ai-iconbtn" onClick={() => { setNoteId(null); reload(); }} aria-label="Back to voice notes"><Back /></button> : <span className="ai-iconbtn-gap" />}
        <h2 id="vd-title" ref={head} tabIndex={-1}>{noteId ? 'Review voice note' : 'Voice delegation'}</h2>
        <button type="button" className="ai-iconbtn" onClick={onClose} aria-label="Close voice delegation"><Close /></button>
      </header>
      <div className="ai-body vd-body">
        <View r={r} retry={reload} loading="Loading voice delegation">
          {(s) => noteId ? <Review id={noteId} onChanged={reload} /> : <Home s={s} reload={reload} openNote={setNoteId} />}
        </View>
      </div>
    </section>
  );
}

function Home({ s, reload, openNote }: { s: any; reload: () => void; openNote: (id: string) => void }) {
  return (
    <div className="vd-stack">
      <ProviderCard s={s} />
      <Recorder s={s} reload={reload} onDone={openNote} />
      <section aria-labelledby="vd-notes-h">
        <h3 id="vd-notes-h" className="ai-h">Voice notes</h3>
        {s.transcripts.length === 0 ? <p className="ai-sub">No voice notes yet.</p> : (
          <ul className="ai-card ai-list">
            {s.transcripts.map((t: any) => (
              <li key={t.id}>
                <button type="button" className="ai-row" onClick={() => openNote(t.id)}>
                  <MicIcon />
                  <span className="ai-text"><strong>{t.preview || 'Voice note'}</strong>
                    <span className="ai-sub">{when(t.created_at)}{t.mine ? '' : ` · ${t.created_by_name}`} · {t.status === 'delegated' ? `${t.delegated} delegated` : `${t.proposed} to review`}</span></span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {s.me.canManage ? <Settings s={s} reload={reload} /> : null}
    </div>
  );
}

function ProviderCard({ s }: { s: any }) {
  const p = s.provider;
  return (
    <div className="ai-card vd-card">
      <p className="vd-line"><strong>Transcription:</strong> {p.name === 'fixture' ? 'Test provider (no outside vendor is called)' : p.name}{p.live ? ' (live, unverified)' : ''}</p>
      <p className="ai-sub">{p.configured ? p.reason : `Speech vendor: not configured. ${p.reason}`}</p>
      <p className="ai-sub">Cost per minute: {p.usdPerMinute === null ? 'Not available' : p.usdPerMinute === 0 ? 'None (test provider)' : `$${p.usdPerMinute} (unverified)`}. {p.usdPerMinute === null ? p.priceNote : ''}</p>
      <p className="ai-sub">{s.structurer.reason}</p>
    </div>
  );
}

// ── Recording ───────────────────────────────────────────────────────────
type MicState = 'granted' | 'denied' | 'prompt' | 'unknown' | 'unsupported' | 'blocked';

/** False when the page's Permissions-Policy header forbids the microphone. */
function policyAllowsMic(): boolean {
  const d = document as any;
  const pol = d.permissionsPolicy ?? d.featurePolicy;
  return typeof pol?.allowsFeature === 'function' ? Boolean(pol.allowsFeature('microphone')) : true;
}

function useMicPermission(): [MicState, () => void] {
  const supported = typeof window !== 'undefined' && typeof (window as any).MediaRecorder === 'function' && Boolean(navigator.mediaDevices?.getUserMedia);
  const [blocked] = useState(() => supported && !policyAllowsMic());
  const [st, setSt] = useState<MicState>(!supported ? 'unsupported' : blocked ? 'blocked' : 'unknown');
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!supported || blocked || !navigator.permissions?.query) return;
    let live = true;
    let status: PermissionStatus | null = null;
    const onChange = () => { if (live && status) setSt(status.state as MicState); };
    navigator.permissions.query({ name: 'microphone' as PermissionName }).then((p) => { status = p; onChange(); p.addEventListener('change', onChange); }, () => { /* the browser does not report it */ });
    return () => { live = false; status?.removeEventListener('change', onChange); };
  }, [supported, blocked, n]);
  return [st, () => setN((x) => x + 1)];
}

const MIC_TEXT: Record<MicState, string> = {
  granted: 'Microphone: allowed.',
  prompt: 'Microphone: your browser will ask the first time you record.',
  unknown: 'Microphone: your browser will ask when you record.',
  denied: 'Microphone: blocked in this browser. Allow it in the site settings, or upload an audio file instead.',
  unsupported: 'Recording is not available in this browser. Upload an audio file instead.',
  blocked: 'Recording from the microphone is blocked by this app\'s security settings (Permissions-Policy). Upload an audio file instead.',
};

function Recorder({ s, reload, onDone }: { s: any; reload: () => void; onDone: (id: string) => void }) {
  const [mic, recheck] = useMicPermission();
  const [recording, setRecording] = useState(false);
  const [status, setStatus] = useState('Ready.');
  const [secs, setSecs] = useState(0);
  const [clip, setClip] = useState<{ blob: Blob; mime: string; url: string; durationMs: number | null; name: string } | null>(null);
  const [typed, setTyped] = useState('');
  const [consentOpen, setConsentOpen] = useState(false);
  const rec = useRef<{ mr: MediaRecorder; stream: MediaStream; chunks: Blob[]; started: number; timer: number } | null>(null);
  const a = useAction();
  const fileId = useId();
  const fixture = s.provider.name === 'fixture';

  useEffect(() => () => {
    const x = rec.current;
    if (x) { window.clearInterval(x.timer); x.stream.getTracks().forEach((t) => t.stop()); }
  }, []);
  useEffect(() => () => { if (clip) URL.revokeObjectURL(clip.url); }, [clip]);

  const start = useCallback(async () => {
    if (!s.me.consent.given) { setConsentOpen(true); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const MR = (window as any).MediaRecorder as typeof MediaRecorder;
      const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) => MR.isTypeSupported?.(t));
      const mr = new MR(stream, type ? { mimeType: type } : undefined);
      const chunks: Blob[] = [];
      mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      mr.onstop = () => {
        const x = rec.current;
        rec.current = null;
        stream.getTracks().forEach((t) => t.stop());
        const mime = baseMime(mr.mimeType || type || 'audio/webm');
        const blob = new Blob(chunks, { type: mime });
        setClip({ blob, mime, url: URL.createObjectURL(blob), durationMs: x ? Date.now() - x.started : null, name: 'Recording' });
        setStatus('Recording stopped. Check it, then send it for transcription.');
      };
      const started = Date.now();
      const timer = window.setInterval(() => setSecs(Math.round((Date.now() - started) / 1000)), 1000);
      rec.current = { mr, stream, chunks, started, timer };
      mr.start();
      setClip(null); setSecs(0); setRecording(true);
      setStatus('Recording. Press the button again to stop.');
    } catch {
      setStatus('The microphone could not be opened. Allow it in your browser, or upload an audio file instead.');
    }
    recheck();
  }, [s.me.consent.given, recheck]);

  const stop = () => {
    const x = rec.current;
    if (!x) return;
    window.clearInterval(x.timer);
    x.mr.stop();
    setRecording(false);
  };

  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    const mime = baseMime(f.type) in { 'audio/webm': 1, 'audio/ogg': 1, 'audio/mp4': 1, 'audio/wav': 1 } ? baseMime(f.type) : MIME_BY_EXT[f.name.split('.').pop()?.toLowerCase() ?? ''];
    if (!mime) { setStatus('Choose a WebM, Ogg, MP4/M4A or WAV audio file.'); return; }
    if (f.size > s.limits.maxBytes) { setStatus(`That file is larger than ${s.limits.maxBytes / 1_000_000} MB.`); return; }
    setClip({ blob: f, mime, url: URL.createObjectURL(f), durationMs: null, name: f.name });
    setStatus(`${f.name} is ready to send.`);
  };

  const send = () => {
    if (!clip) return;
    if (!s.me.consent.given) { setConsentOpen(true); return; }
    void a.run(async () => {
      setStatus('Sending and transcribing…');
      const body = { mime: clip.mime, base64: await toBase64(clip.blob), durationMs: clip.durationMs, testTranscript: fixture && typed.trim() ? typed.trim() : null, idempotencyKey: newKey() };
      try {
        const res = await post<any>('/api/voice/recordings', body);
        setStatus('Transcribed. Review the proposed tasks.');
        setClip(null); setTyped('');
        reload();
        onDone(res.transcriptId);
        return res;
      } catch (e) {
        setStatus(e instanceof ApiError ? e.failure.message : 'Sending failed.');
        throw e;
      }
    });
  };

  if (!s.policy.enabled || !s.me.canRecord) {
    return (
      <section className="ai-card vd-card" aria-labelledby="vd-rec-h">
        <h3 id="vd-rec-h" className="vd-h3">Record</h3>
        <p className="ai-sub">{s.me.reason}</p>
      </section>
    );
  }
  const canMic = mic !== 'unsupported' && mic !== 'denied' && mic !== 'blocked';
  return (
    <section className="ai-card vd-card" aria-labelledby="vd-rec-h">
      <h3 id="vd-rec-h" className="vd-h3">Record</h3>
      <p className="ai-sub">{MIC_TEXT[mic]} Audio is kept for {s.me.retentionDays} days.</p>
      {canMic ? (
        <div className="vd-recbar">
          <button type="button" className={recording ? 'vd-rec on' : 'vd-rec'} aria-pressed={recording} onClick={() => (recording ? stop() : void start())} disabled={a.busy}>
            {recording ? <StopIcon /> : <MicIcon />}<span>{recording ? 'Stop recording' : 'Start recording'}</span>
          </button>
          {recording ? <span className="vd-timer" aria-hidden="true">{mmss(secs)}</span> : null}
        </div>
      ) : null}
      <p className="vd-status" role="status" aria-live="polite">{status}</p>
      <div className="vd-file">
        <label htmlFor={fileId} className="ai-secondary vd-filebtn">Upload an audio file</label>
        <input id={fileId} type="file" className="vd-fileinput" accept="audio/webm,audio/ogg,audio/mp4,audio/wav,.webm,.ogg,.m4a,.mp4,.wav" onChange={pick} disabled={recording || a.busy} />
        <span className="ai-sub">WebM, Ogg, MP4/M4A or WAV, up to {s.limits.maxBytes / 1_000_000} MB.</span>
      </div>
      {clip ? (
        <div className="vd-clip">
          <audio controls src={clip.url} aria-label={`${clip.name} preview`} />
          {fixture ? (
            <label className="ai-field"><span>Test transcript (test provider only)</span>
              <textarea rows={3} maxLength={8000} value={typed} onChange={(e) => setTyped(e.target.value)} aria-describedby={`${fileId}-tt`} />
              <span id={`${fileId}-tt`} className="ai-sub">No speech vendor is configured, so the test provider cannot hear audio. Type what you said.</span>
            </label>
          ) : null}
          <span className="ai-actions">
            <button type="button" className="ai-primary" onClick={send} disabled={a.busy}>Send for transcription</button>
            <button type="button" className="ai-secondary" onClick={() => { setClip(null); setStatus('Discarded. Ready.'); }} disabled={a.busy}>Discard</button>
          </span>
        </div>
      ) : null}
      {a.node}
      {consentOpen ? <Consent s={s} onClose={(given) => { setConsentOpen(false); if (given) { reload(); setStatus('Consent saved. You can record now.'); } }} /> : null}
    </section>
  );
}

function Consent({ s, onClose }: { s: any; onClose: (given: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const a = useAction();
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  const agree = () => void a.run(async () => { await post('/api/voice/consent', { consentVersion: s.consent.version }); ref.current?.close(); onClose(true); });
  return (
    <dialog ref={ref} className="mbm vd-consent" aria-labelledby="vd-consent-h" aria-describedby="vd-consent-t"
      // React bubbles close/cancel to the AI workspace dialog around us; stop them here.
      onClose={(e) => e.stopPropagation()} onCancel={(e) => { e.preventDefault(); e.stopPropagation(); ref.current?.close(); onClose(false); }}>
      <h2 id="vd-consent-h">Consent to voice recording</h2>
      <p id="vd-consent-t">{s.consent.text}</p>
      {a.node}
      <span className="ai-actions">
        <button type="button" className="ai-primary" onClick={agree} disabled={a.busy}>I agree</button>
        <button type="button" className="ai-secondary" onClick={() => { ref.current?.close(); onClose(false); }}>Not now</button>
      </span>
    </dialog>
  );
}

// ── Review ──────────────────────────────────────────────────────────────
function Review({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [r, reload] = useResource<any>(`/api/voice/transcripts/${id}`);
  const a = useAction();
  const [problems, setProblems] = useState<Record<string, string>>({});
  const refresh = () => { reload(); onChanged(); };
  const delegate = (d: any) => void a.run(async () => {
    try {
      const res = await post<any>(`/api/voice/transcripts/${id}/delegate`, { expected: d.items.map((i: any) => ({ id: i.id, version: i.version })) });
      setProblems({});
      refresh();
      return res;
    } catch (e) {
      const list = e instanceof ApiError && e.failure.kind === 'conflict' ? ((e.failure.details as any)?.problems ?? []) : [];
      setProblems(Object.fromEntries(list.map((p: any) => [p.itemId, p.problem])));
      throw e;
    }
  }, (res: any) => `Delegated: ${res.tasks.length} task${res.tasks.length === 1 ? '' : 's'} created.`);
  return (
    <View r={r} retry={reload} loading="Loading the voice note">
      {(d) => {
        const t = d.transcript;
        const open = d.items.filter((i: any) => i.status === 'proposed');
        return (
          <div className="vd-stack">
            <section className="ai-card vd-card" aria-labelledby="vd-tr-h">
              <h3 id="vd-tr-h" className="vd-h3">Transcript</h3>
              <p className="ai-sub">{when(t.created_at)} · {t.created_by_name} · {t.provider === 'fixture' ? 'Test provider' : t.provider}{t.source === 'test_transcript' ? ' (typed test transcript)' : ''}</p>
              <ol className="vd-segments">{(t.segments as any[]).map((sg, k) => <li key={k}>{sg.text}</li>)}</ol>
              <dl className="vd-meta">
                <dt>Language</dt><dd>{t.language ?? 'Not measured'}</dd>
                <dt>Confidence</dt><dd>{t.confidence === null ? 'Not measured' : `${Math.round(Number(t.confidence) * 100)}%`}</dd>
                <dt>Length</dt><dd>{t.duration_sec === null ? 'Not measured' : mmss(Number(t.duration_sec))}</dd>
                <dt>Cost estimate</dt><dd>{t.cost_estimate_minor === null ? `Not available. ${t.cost_basis}` : `$${(t.cost_estimate_minor / 100).toFixed(2)}`}</dd>
              </dl>
              <Recording rec={d.recording} onChanged={refresh} />
            </section>
            <section aria-labelledby="vd-items-h">
              <div className="ai-h-row"><h3 id="vd-items-h" className="ai-h">Proposed tasks</h3>
                {d.canEdit ? <button type="button" className="ai-link" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/voice/transcripts/${id}/structure`, { mode: 'rules' }); refresh(); }, 'Rebuilt with the rule-based structurer.')}>Rebuild with rules</button> : null}</div>
              <p className="ai-sub">{t.structurer_note}</p>
              {d.items.length === 0 ? <p className="ai-sub">No instructions were found in this voice note.</p> : (
                <ol className="vd-items">{d.items.map((it: any) => <Item key={`${it.id}:${it.version}`} it={it} d={d} problem={problems[it.id]} onSaved={reload} />)}</ol>
              )}
            </section>
            {a.node}
            {d.canDelegate ? (
              <div className="vd-delegate">
                <p className="ai-sub">Each kept task is created as shown and assigned. Agent tasks wait for Run agent in the project, which checks certification, budget and assignment.</p>
                <span className="ai-actions">
                  <button type="button" className="ai-primary" disabled={a.busy || open.length === 0} onClick={() => delegate(d)}>Delegate {open.length} task{open.length === 1 ? '' : 's'}</button>
                  <button type="button" className="ai-secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/voice/transcripts/${id}/discard`, {}); refresh(); }, 'Discarded.')}>Discard voice note</button>
                </span>
              </div>
            ) : t.status === 'ready' ? <p className="ai-note" role="note">Only an owner or manager can delegate. The owner can open this voice note to delegate it.</p>
              : <p className="ai-note" role="note">{t.status === 'delegated' ? 'Delegated. The tasks are in their projects.' : 'Discarded.'}</p>}
          </div>
        );
      }}
    </View>
  );
}

function Recording({ rec, onChanged }: { rec: any; onChanged: () => void }) {
  const a = useAction();
  if (!rec) return null;
  if (rec.status !== 'stored') return <p className="ai-sub">Audio deleted {rec.purgeReason === 'retention' ? 'at the end of its retention period' : 'on request'} ({when(rec.purgedAt)}).</p>;
  return (
    <div className="vd-clip">
      <audio controls preload="none" src={`/api/voice/recordings/${rec.id}/audio`} aria-label="Recorded audio" />
      <p className="ai-sub">Audio is deleted on {when(rec.retentionUntil)}. Each play is recorded.</p>
      {rec.canDelete ? <button type="button" className="ai-secondary vd-self" disabled={a.busy} onClick={() => void a.run(async () => { await del(`/api/voice/recordings/${rec.id}`); onChanged(); }, 'Audio deleted.')}>Delete audio now</button> : null}
      {a.node}
    </div>
  );
}

function Item({ it, d, problem, onSaved }: { it: any; d: any; problem?: string; onSaved: () => void }) {
  const a = useAction();
  const [title, setTitle] = useState(it.title);
  const id = useId();
  const editable = d.canEdit && it.status !== 'delegated';
  const save = (body: Record<string, unknown>) => void a.run(async () => { await patch(`/api/voice/items/${it.id}`, { ...body, expectedVersion: it.version }); onSaved(); });
  const project = d.directory.projects.find((p: any) => p.id === it.project_id);
  const people = project ? d.directory.people.filter((p: any) => p.role !== 'staff' || p.clientIds.includes(project.clientId)) : [];
  const agents = project ? d.directory.agents.filter((g: any) => g.status === 'active' && g.certified && g.projects.includes(project.id)) : [];
  const hidden = project ? d.directory.agents.length - agents.length : 0;
  const assignee = it.assignee_kind ? `${it.assignee_kind}:${it.assignee_id}` : '';
  const heard = [it.assignee_hint && `who: “${it.assignee_hint}”`, it.client_hint && `for: “${it.client_hint}”`, it.due_hint && `when: “${it.due_hint}”`].filter(Boolean).join(' · ');
  const dropped = it.status === 'dropped';
  return (
    <li className={`ai-card vd-item${dropped ? ' dropped' : ''}`} aria-labelledby={`${id}-t`}>
      <p className="vd-item-head"><strong id={`${id}-t`}>{it.status === 'delegated' ? 'Task created' : dropped ? 'Dropped' : `Task ${it.position + 1}`}</strong>
        {editable ? <button type="button" className="ai-link" disabled={a.busy} onClick={() => save({ status: dropped ? 'proposed' : 'dropped' })}>{dropped ? 'Keep this task' : 'Drop this task'}</button> : null}</p>
      <p className="ai-sub">Heard: “{it.source_text}”{heard ? ` (${heard})` : ''}</p>
      {problem ? <p className="note err" role="alert">{problem}</p> : null}
      <label className="ai-field"><span>Title</span>
        <input value={title} maxLength={200} disabled={!editable || dropped} onChange={(e) => setTitle(e.target.value)} onBlur={() => { if (title.trim() && title.trim() !== it.title) save({ title: title.trim() }); }} /></label>
      <div className="vd-grid">
        <label className="ai-field"><span>Project</span>
          <select value={it.project_id ?? ''} disabled={!editable || dropped} onChange={(e) => save({ projectId: e.target.value || null, ...(e.target.value !== it.project_id ? { assignee: null } : {}) })}>
            <option value="">Choose a project</option>
            {d.directory.projects.map((p: any) => <option key={p.id} value={p.id}>{p.clientName}: {p.name}</option>)}
          </select></label>
        <label className="ai-field"><span>Assign to</span>
          <select value={assignee} disabled={!editable || dropped || !project || !d.canDelegate} onChange={(e) => { const [kind, aid] = e.target.value.split(':'); save({ assignee: e.target.value ? { kind, id: aid } : null }); }}>
            <option value="">{project ? 'Choose who does it' : 'Choose a project first'}</option>
            {people.length ? <optgroup label="People">{people.map((p: any) => <option key={p.id} value={`membership:${p.id}`}>{p.name} ({ROLE[p.role] ?? p.role})</option>)}</optgroup> : null}
            {agents.length ? <optgroup label="Certified agents">{agents.map((g: any) => <option key={g.id} value={`agent:${g.id}`}>{g.name} (agent)</option>)}</optgroup> : null}
          </select></label>
        <label className="ai-field"><span>Due</span>
          <input type="date" value={it.due_at ? String(it.due_at).slice(0, 10) : ''} disabled={!editable || dropped} onChange={(e) => save({ dueAt: e.target.value ? `${e.target.value}T12:00:00.000Z` : null })} /></label>
        <label className="ai-field"><span>Department</span>
          <select value={it.department} disabled={!editable || dropped} onChange={(e) => save({ department: e.target.value })}>
            {d.departments.map((k: string) => <option key={k} value={k}>{DEPT[k] ?? k}</option>)}
          </select></label>
      </div>
      {project && hidden > 0 && editable ? <p className="ai-sub">{hidden} agent{hidden === 1 ? ' is' : 's are'} not listed: not certified for task drafts or not assigned to this project.</p> : null}
      {a.node}
    </li>
  );
}

// ── Owner settings ──────────────────────────────────────────────────────
function Settings({ s, reload }: { s: any; reload: () => void }) {
  const p = s.policy;
  const [days, setDays] = useState(String(p.defaultRetentionDays));
  const a = useAction();
  const [perms, reloadPerms] = useResource<any[]>('/api/voice/permissions');
  const save = (over: Record<string, unknown>) => void a.run(async () => {
    await put('/api/voice/policy', { enabled: p.enabled, defaultRetentionDays: p.defaultRetentionDays, managersSeeAll: p.managersSeeAll, modelStructuring: p.modelStructuring, expectedVersion: p.version, ...over });
    reload();
  }, 'Saved.');
  const grant = (m: any, mayRecord: boolean) => void a.run(async () => {
    await put(`/api/voice/permissions/${m.membershipId}`, { mayRecord, retentionDays: m.retentionDays, expectedVersion: m.version });
    reloadPerms();
  }, 'Saved.');
  return (
    <section className="ai-card vd-card" aria-labelledby="vd-set-h">
      <h3 id="vd-set-h" className="vd-h3">Voice settings (owner)</h3>
      <p className="ai-sub">Changes ask for your authenticator code.</p>
      <Switch label="Voice recording" help="Off by default. When on, you and the people you allow can record." checked={p.enabled} disabled={a.busy} onChange={(v) => save({ enabled: v })} />
      <Switch label="Managers can open everyone's voice notes" checked={p.managersSeeAll} disabled={a.busy} onChange={(v) => save({ managersSeeAll: v })} />
      <Switch label="Orchestrator structures voice notes" help="Only when it is certified and within budget; otherwise the rule-based structurer is used." checked={p.modelStructuring} disabled={a.busy} onChange={(v) => save({ modelStructuring: v })} />
      <div className="vd-days">
        <label className="ai-field"><span>Keep audio for (days)</span>
          <input type="number" inputMode="numeric" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} /></label>
        <button type="button" className="ai-secondary" disabled={a.busy || !(Number(days) >= 1 && Number(days) <= 365) || Number(days) === p.defaultRetentionDays} onClick={() => save({ defaultRetentionDays: Number(days) })}>Save days</button>
      </div>
      <h4 className="vd-h4">Who may record</h4>
      <View r={perms} retry={reloadPerms} loading="Loading the team">
        {(list) => (
          <div>{list.map((m: any) => (
            <Switch key={m.membershipId} label={`${m.name} (${ROLE[m.role] ?? m.role})`} help={m.consentedAt ? 'Consent given' : 'No consent yet'}
              checked={m.mayRecord} disabled={a.busy || m.role === 'owner'} onChange={(v) => grant(m, v)} />
          ))}</div>
        )}
      </View>
      <button type="button" className="ai-link" disabled={a.busy} onClick={() => void a.run(async () => { const r = await post<any>('/api/voice/retention/run', {}); reload(); return r; }, (r: any) => `Retention checked: ${r.purged} recording${r.purged === 1 ? '' : 's'} deleted.`)}>Run retention check now</button>
      {a.node}
    </section>
  );
}

