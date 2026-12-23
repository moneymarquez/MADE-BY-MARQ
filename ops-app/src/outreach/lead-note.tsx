import { useCallback, useEffect, useRef, useState } from 'react';
import { put } from '../lib';


// #87: the lead's Notes box, shared by the review card and the Showcase
// (#88). Autosaves a short pause after typing stops and when the box loses
// focus; a failed save keeps the text and says so. One note per lead.

export interface NoteValue { body: string; version: number; updatedAt: string | null }

const PAUSE_MS = 800;
const JUST_NOW_MS = 60_000;

export function LeadNotes({ opportunityId, initial, id = 'lead-note' }: { opportunityId: string; initial?: NoteValue | null; id?: string }) {
  const [text, setText] = useState(initial?.body ?? '');
  const [state, setState] = useState<'idle' | 'saved' | 'just' | 'error'>(initial?.body ? 'saved' : 'idle');
  const saved = useRef(initial?.body ?? '');
  const latest = useRef(text);
  const busy = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const justTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);

  const save = useCallback(async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (busy.current || latest.current === saved.current) return;
    busy.current = true;
    const body = latest.current;
    try {
      await put(`/api/lie/opportunities/${opportunityId}/note`, { body });
      saved.current = body;
      if (alive.current) {
        setState('just');
        if (justTimer.current) clearTimeout(justTimer.current);
        justTimer.current = setTimeout(() => { if (alive.current) setState('saved'); }, JUST_NOW_MS);
      }
    } catch {
      if (alive.current) setState('error');
    } finally {
      busy.current = false;
    }
    // Typed more while that save was on its way: save again.
    if (latest.current !== saved.current && alive.current) timer.current = setTimeout(() => void save(), PAUSE_MS);
  }, [opportunityId]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (justTimer.current) clearTimeout(justTimer.current);
      // Leaving the card (next lead, Close): don't lose the last few words.
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      if (latest.current !== saved.current && !busy.current) void put(`/api/lie/opportunities/${opportunityId}/note`, { body: latest.current }).catch(() => {});
    };
  }, [opportunityId]);

  const onChange = (v: string) => {
    setText(v); latest.current = v;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), PAUSE_MS);
  };
  const status = state === 'just' ? 'Saved just now' : state === 'saved' ? 'Saved' : state === 'error' ? 'Not saved. Your text is kept; type or tap away to try again.' : '';
  return <NotesField id={id} value={text} onChange={onChange} onBlur={() => void save()} status={status} error={state === 'error'} />;
}

/** The glass Notes card (DESIGN-IOS26 Lead Card §6): a labelled text box
 *  with a live save status. */
function NotesField({ id, value, onChange, onBlur, status, error }: { id: string; value: string; onChange: (v: string) => void; onBlur: () => void; status: string; error: boolean }) {
  return (
    <section className="mbm-notes mbm-glass" aria-labelledby={`${id}-h`}>
      <div className="mbm-notes-head">
        <h3 id={`${id}-h`}><label htmlFor={id}>Notes</label></h3>
        <span className={`mbm-notes-status${error ? ' is-error' : ''}`} role="status" aria-live="polite">{status ? (error ? status : `✓ ${status}`) : ''}</span>
      </div>
      <textarea id={id} value={value} rows={3} maxLength={4000} placeholder="Gatekeeper name, best time, what they said…" onChange={(e) => onChange(e.target.value)} onBlur={onBlur} />
    </section>
  );
}
