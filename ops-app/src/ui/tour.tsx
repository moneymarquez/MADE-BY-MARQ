import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ApiError, get, post } from '../lib';
import './tour.css';

// First-login tour (interface v3, step A): five steps for the person's role.
// GET /api/me/tour says whether it has been finished or skipped for this
// role and tour version; it opens by itself only when the owner has switched
// tours on (OPS_FLAG_TOURS) and the person has not seen this version. Anyone
// can replay it: dispatch `mbm:tour` (the profile menu and the portal's
// Guide button do). Finishing or skipping is saved on the server.

type TourRole = 'owner' | 'staff' | 'client';
interface TourState { role: TourRole; version: number; status: 'done' | 'skipped' | null; autoStart: boolean }
interface Step { title: string; body: string }

const TOURS: Record<TourRole, Step[]> = {
  owner: [
    { title: 'Home', body: 'Start here each day. Today shows your next action and the numbers that matter, Approvals & inbox holds what is waiting on you, and Calendar has your meetings.' },
    { title: 'Sales', body: 'Everything that wins new clients: Power Hour for your calls, Follow-ups, Pipeline, the Lead pool and Find leads, Cold email, Website inquiries, the Scorecard and Pitches.' },
    { title: 'Clients', body: 'Each client from first call to delivery: Client profiles, Projects, Studio and the Task Desk.' },
    { title: 'Management', body: 'Running the business: Growth plans, Billing & pricing (the services catalog and proposals), Analytics, Integrations, and client marketing and growth channels.' },
    { title: 'Workforce', body: 'Your people and agents: People and invitations, AI workforce, Agent settings with spending limits, the Academy and Recruiting. Replay this tour any time from your profile button.' },
  ],
  staff: [
    { title: 'Today', body: 'Your daily call goal, callbacks due and anything waiting on you.' },
    { title: 'Power Hour', body: 'Call the leads in your queue one at a time and record each outcome. The Lead pool and Find leads keep the queue full.' },
    { title: 'Follow-ups', body: 'Every callback you promised, so none goes stale.' },
    { title: 'My pipeline', body: 'Your own opportunities, your scorecard and the clients you work with. You only see the companies assigned to you.' },
    { title: 'Training', body: 'The Academy holds your SOPs and certification. The agent guide, where you practise checking, holding and correcting agent work, will be added here. Replay this tour from your profile button.' },
  ],
  client: [
    { title: 'Overview', body: 'Where your project stands and anything that needs you.' },
    { title: 'My project', body: 'Milestones and progress, step by step.' },
    { title: 'Results', body: 'Your numbers. Only verified figures are shown; anything not yet measured says so.' },
    { title: 'Billing', body: 'Your proposals, agreements and payments.' },
    { title: 'Support', body: 'Ask your team a question or request a change. Replay this tour any time with the Guide button.' },
  ],
};

export function Tour({ variant }: { variant: 'ops' | 'portal' }) {
  const [state, setState] = useState<TourState | null>(null);
  const [open, setOpen] = useState(false);
  const [i, setI] = useState(0);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    let live = true;
    get<TourState>('/api/me/tour').then((t) => { if (!live) return; setState(t); if (t.autoStart) { setI(0); setOpen(true); } }, () => undefined);
    const replay = () => { setI(0); setMsg(null); setOpen(true); };
    window.addEventListener('mbm:tour', replay);
    return () => { live = false; window.removeEventListener('mbm:tour', replay); };
  }, []);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open, state]);

  const finish = useCallback(async (status: 'done' | 'skipped') => {
    if (!state) { setOpen(false); return; }
    setBusy(true);
    try {
      const t = await post<TourState>('/api/me/tour', { version: state.version, status });
      setState(t);
      setOpen(false);
    } catch (e) {
      setMsg(e instanceof ApiError ? `${e.failure.message} The tour will show again next time.` : 'Could not save. The tour will show again next time.');
    } finally { setBusy(false); }
  }, [state]);

  if (!state) return null;
  const steps = TOURS[state.role];
  const s = steps[i]!;
  const last = i === steps.length - 1;
  return (
    <dialog ref={ref} className={`mbm-tour mbm-tour-${variant}`} aria-labelledby={titleId}
      onCancel={(e) => { e.preventDefault(); if (!busy) void finish('skipped'); }}>
      <p className="mbm-tour-step">Step {i + 1} of {steps.length}</p>
      <ol className="mbm-tour-dots" aria-hidden="true">{steps.map((x, n) => <li key={x.title} className={n === i ? 'on' : n < i ? 'past' : undefined} />)}</ol>
      <h2 id={titleId}>{s.title}</h2>
      <p className="mbm-tour-body">{s.body}</p>
      {msg ? <p className="mbm-tour-msg" role="alert">{msg}</p> : null}
      <div className="mbm-tour-actions">
        {msg ? <button type="button" className="mbm-tour-btn" onClick={() => setOpen(false)}>Close</button> : <>
          <button type="button" className="mbm-tour-link" disabled={busy} onClick={() => void finish('skipped')}>Skip tour</button>
          <span>
            {i > 0 ? <button type="button" className="mbm-tour-btn" disabled={busy} onClick={() => setI(i - 1)}>Back</button> : null}
            {last
              ? <button type="button" className="mbm-tour-btn primary" disabled={busy} onClick={() => void finish('done')}>Done</button>
              : <button type="button" className="mbm-tour-btn primary" onClick={() => setI(i + 1)}>Next</button>}
          </span>
        </>}
      </div>
    </dialog>
  );
}
