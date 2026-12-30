import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { historyDepth } from './ui/back-route';

// Shared client for the ops app and the client portal. Same-origin only:
// the session is an HttpOnly cookie the browser sends automatically, and
// every write carries JSON + the page's Origin (checked by the server).

export type ApiFailure =
  | { kind: 'unauthenticated'; message: string }
  | { kind: 'step_up'; message: string }
  | { kind: 'denied'; message: string; code?: string }
  | { kind: 'not_found'; message: string }
  | { kind: 'conflict'; message: string; code?: string; details?: unknown }
  | { kind: 'invalid'; message: string; details?: unknown }
  | { kind: 'unavailable'; message: string; reference?: string };

export class ApiError extends Error {
  failure: ApiFailure;
  constructor(failure: ApiFailure) {
    super(failure.message);
    this.failure = failure;
  }
}

type StepUpHandler = () => Promise<boolean>;
let stepUpHandler: StepUpHandler | null = null;
/** The shell registers a dialog; a 401 step_up_required asks it, then retries once. */
export function onStepUp(h: StepUpHandler | null) {
  stepUpHandler = h;
}
const authListeners = new Set<() => void>();
export function onSignedOut(fn: () => void) {
  authListeners.add(fn);
  return () => { authListeners.delete(fn); };
}

/** Recent GET results, so a page opened before shows at once while it
 *  refreshes. Any change (POST, PUT, PATCH, DELETE) or sign-out clears it,
 *  so nothing stale survives an action. Memory only, never stored. */
const RECENT = new Map<string, unknown>();
const RECENT_MAX = 120;
export const recentClear = () => RECENT.clear();
function remember(path: string, data: unknown) {
  RECENT.delete(path);
  RECENT.set(path, data);
  if (RECENT.size > RECENT_MAX) RECENT.delete(RECENT.keys().next().value as string);
}

export async function api<T = any>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, retried = false): Promise<T> {
  if (method !== 'GET') RECENT.clear();
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: method === 'GET' ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiError({ kind: 'unavailable', message: 'You appear to be offline. Check your connection and try again.' });
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (res.ok) return data as T;
  const message: string = data?.error ?? 'Something went wrong.';
  const code: string | undefined = data?.code;
  if (res.status === 401 && code === 'step_up_required' && !retried && stepUpHandler) {
    if (await stepUpHandler()) return api<T>(method, path, body, true);
    throw new ApiError({ kind: 'step_up', message: 'Confirmation was cancelled.' });
  }
  if (res.status === 401 && code === 'step_up_required') throw new ApiError({ kind: 'step_up', message });
  if (res.status === 401) {
    RECENT.clear();
    authListeners.forEach((f) => f());
    throw new ApiError({ kind: 'unauthenticated', message });
  }
  if (res.status === 403) throw new ApiError({ kind: 'denied', message, code });
  if (res.status === 404 || res.status === 410) throw new ApiError({ kind: 'not_found', message });
  if (res.status === 409) throw new ApiError({ kind: 'conflict', message, code, details: data?.details });
  if (res.status === 400 || res.status === 415 || res.status === 422) throw new ApiError({ kind: 'invalid', message, details: data?.details });
  throw new ApiError({ kind: 'unavailable', message, reference: data?.correlation_id });
}

export const get = <T = any,>(p: string) => api<T>('GET', p);
export const post = <T = any,>(p: string, b?: unknown) => api<T>('POST', p, b);
export const patch = <T = any,>(p: string, b?: unknown) => api<T>('PATCH', p, b);
export const put = <T = any,>(p: string, b?: unknown) => api<T>('PUT', p, b);
export const del = <T = any,>(p: string) => api<T>('DELETE', p, {});

export type Resource<T> = { state: 'loading' } | { state: 'ready'; data: T } | { state: 'error'; failure: ApiFailure };

/** Loads a GET resource with explicit loading / error states and reload. */
export function useResource<T = any>(path: string | null): [Resource<T>, () => void] {
  const [r, setR] = useState<Resource<T>>(() => (path && RECENT.has(path) ? { state: 'ready', data: RECENT.get(path) as T } : { state: 'loading' }));
  const [n, setN] = useState(0);
  const reload = useCallback(() => setN((x) => x + 1), []);
  useEffect(() => {
    if (!path) return;
    let live = true;
    setR((prev) => (RECENT.has(path) && n === 0 ? { state: 'ready', data: RECENT.get(path) as T } : prev.state === 'ready' ? prev : { state: 'loading' }));
    get<T>(path).then(
      (data) => { remember(path, data); if (live) setR({ state: 'ready', data }); },
      (e: unknown) => live && setR({ state: 'error', failure: e instanceof ApiError ? e.failure : { kind: 'unavailable', message: String(e) } }),
    );
    return () => {
      live = false;
    };
  }, [path, n]);
  return [r, reload];
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="state" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" /> {label}…
    </div>
  );
}

/** Empty state: what is missing, one sentence on why, and the next step. */
export function Empty({ title, why, action, icon, children }: { title: string; why?: ReactNode; action?: ReactNode; icon?: ReactNode; children?: ReactNode }) {
  return (
    <div className="state empty">
      {icon ? <span className="state-icon">{icon}</span> : null}
      <p className="state-title">{title}</p>
      {why ? <p className="state-why">{why}</p> : null}
      {children}
      {action ? <div className="row state-action">{action}</div> : null}
    </div>
  );
}

export function Failure({ failure, retry }: { failure: ApiFailure; retry?: () => void }) {
  const title =
    failure.kind === 'denied' ? 'You don’t have access to this'
      : failure.kind === 'not_found' ? 'Not found'
        : failure.kind === 'unavailable' ? 'Temporarily unavailable'
          : failure.kind === 'unauthenticated' ? 'Please sign in again'
            : 'This could not be completed';
  return (
    <div className={`state failure ${failure.kind}`} role="alert">
      <p className="state-title">{title}</p>
      <p>{failure.message}</p>
      {'reference' in failure && failure.reference ? <p className="muted small">Reference: {failure.reference}</p> : null}
      {retry && (failure.kind === 'unavailable' || failure.kind === 'conflict') ? (
        <button type="button" onClick={retry}>Try again</button>
      ) : null}
    </div>
  );
}

/** Renders the right explicit state for a resource, or children(data). */
export function View<T>({ r, retry, children, loading }: { r: Resource<T>; retry?: () => void; children: (d: T) => ReactNode; loading?: string }) {
  if (r.state === 'loading') return <Loading label={loading} />;
  if (r.state === 'error') return <Failure failure={r.failure} retry={retry} />;
  return <>{children(r.data)}</>;
}

/** Runs an action with busy state and a visible, announced result. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  /** okText may be a function of the server's result, so the message reports
   *  what actually happened (for example a refused agent run), never an
   *  assumed success. Returning null from it shows nothing. */
  const run = useCallback(async <T,>(fn: () => Promise<T>, okText?: string | ((r: T) => { ok: boolean; text: string } | string | null)): Promise<T | undefined> => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      if (typeof okText === 'string') setMsg({ ok: true, text: okText });
      else if (okText) {
        const m = okText(r);
        if (typeof m === 'string') setMsg({ ok: true, text: m });
        else if (m) setMsg(m);
      }
      return r;
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.failure.message : 'Something went wrong.' });
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  const node = msg ? (
    <p className={msg.ok ? 'note ok' : 'note err'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>
  ) : null;
  return { busy, run, node, setMsg };
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint ? <span className="muted small">{hint}</span> : null}
    </label>
  );
}

export function Dialog({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} aria-labelledby={titleId} onClose={onClose} onCancel={onClose}>
      <h2 id={titleId}>{title}</h2>
      {children}
    </dialog>
  );
}

export type AskField = {
  name: string;
  label: string;
  type?: 'text' | 'textarea' | 'datetime-local' | 'date' | 'number' | 'checkbox';
  required?: boolean;
  initial?: string | number | boolean;
  min?: number;
  max?: number;
  hint?: string;
};
export type AskOptions = { title: string; body?: ReactNode; fields?: AskField[]; confirmLabel?: string; danger?: boolean };
type AskValues = Record<string, string | number | boolean>;

/** In-app replacement for window.prompt / window.confirm: an accessible modal
 *  form whose answer is awaited. Resolves to the values, or null on cancel.
 *  Render `node` once in the component that calls `ask`. */
export function useAsk() {
  const [state, setState] = useState<(AskOptions & { resolve: (v: AskValues | null) => void }) | null>(null);
  const ask = useCallback((o: AskOptions) => new Promise<AskValues | null>((resolve) => setState({ ...o, resolve })), []);
  const finish = (v: AskValues | null) => { state?.resolve(v); setState(null); };
  const node = state ? <AskDialog key={state.title} o={state} finish={finish} /> : null;
  return { ask, node };
}

function AskDialog({ o, finish }: { o: AskOptions; finish: (v: AskValues | null) => void }) {
  const fields = o.fields ?? [];
  const [v, setV] = useState<AskValues>(() => Object.fromEntries(fields.map((f) => [f.name, f.initial ?? (f.type === 'checkbox' ? false : '')])));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const out: AskValues = {};
    for (const f of fields) {
      const x = v[f.name];
      out[f.name] = f.type === 'number' ? Number(x) : typeof x === 'string' ? x.trim() : x;
    }
    finish(out);
  };
  return (
    <Dialog open title={o.title} onClose={() => finish(null)}>
      <form className="stack" onSubmit={submit}>
        {o.body ? <div>{o.body}</div> : null}
        {fields.map((f, i) => f.type === 'checkbox' ? (
          <label key={f.name} className="check"><input type="checkbox" checked={Boolean(v[f.name])} onChange={(e) => setV({ ...v, [f.name]: e.target.checked })} /> {f.label}</label>
        ) : (
          <Field key={f.name} label={f.label} hint={f.hint}>
            {f.type === 'textarea' ? (
              <textarea autoFocus={i === 0} required={f.required} rows={3} value={String(v[f.name] ?? '')} onChange={(e) => setV({ ...v, [f.name]: e.target.value })} />
            ) : (
              <input autoFocus={i === 0} required={f.required} type={f.type ?? 'text'} min={f.min} max={f.max} value={String(v[f.name] ?? '')} onChange={(e) => setV({ ...v, [f.name]: e.target.value })} />
            )}
          </Field>
        ))}
        <div className="row wrap">
          <button type="submit" className={o.danger ? 'danger' : undefined}>{o.confirmLabel ?? 'Confirm'}</button>
          <button type="button" className="secondary" onClick={() => finish(null)}>Cancel</button>
        </div>
      </form>
    </Dialog>
  );
}

/** Path routes for the ops app (/login, /app/overview, …). Same-origin
 *  links to /app/* are handled in place, without a full page load; the
 *  server gates the same paths on a full load. */
export function navigate(to: string, replace = false) {
  if (to === window.location.pathname + window.location.search + window.location.hash) return;
  // Count in-app pages behind each entry so Back knows whether
  // history.back() stays inside the app (see ui/back-route.ts).
  const depth = historyDepth(window.history.state) + (replace ? 0 : 1);
  window.history[replace ? 'replaceState' : 'pushState']({ mbmDepth: depth }, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

/** Deep links to a section of a page (`/app/…#payment-<id>`): once `ready`,
 *  opens a surrounding <details> and scrolls the element with that id into
 *  view. Returns whether the hash names one of `ids`. */
export function useHashTarget(ids: string[], ready: boolean): boolean {
  const hash = typeof window === 'undefined' ? '' : window.location.hash.slice(1);
  const hit = ids.includes(hash);
  useEffect(() => {
    if (!hit || !ready) return;
    const el = document.getElementById(hash);
    if (!el) return;
    const d = el.closest('details');
    if (d) d.open = true;
    el.scrollIntoView({ block: 'start' });
  }, [hit, ready, hash]);
  return hit;
}

export function usePathRoute(): string {
  const read = () => window.location.pathname;
  const [path, setPath] = useState(read);
  useEffect(() => {
    const f = () => setPath(read());
    const click = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a');
      const href = a?.getAttribute('href');
      if (!a || !href || a.target || !/^\/(app|login)(\/|$|\?)/.test(href)) return;
      e.preventDefault();
      navigate(href);
    };
    window.addEventListener('popstate', f);
    document.addEventListener('click', click);
    return () => {
      window.removeEventListener('popstate', f);
      document.removeEventListener('click', click);
    };
  }, []);
  return path;
}

export function useHashRoute(): [string, (to: string) => void] {
  const read = () => (window.location.hash.replace(/^#/, '') || '/');
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const f = () => setRoute(read());
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return [route, (to: string) => { window.location.hash = to; }];
}

export const money = (minor: number | string, currency = 'usd') =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency: currency.toUpperCase() }).format(Number(minor) / 100);
export const when = (iso: string | null | undefined, tz?: string) =>
  iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', ...(tz ? { timeZone: tz } : {}) }).format(new Date(iso)) : '—';
export const day = (iso: string | null | undefined) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso)) : '—');
export const label = (s: string) => s.replace(/_/g, ' ');
/** Today's date (YYYY-MM-DD) in a time zone: the business zone when the
 *  server gave one, otherwise this device's. Never the UTC date, which is
 *  already tomorrow on a US evening. */
export const todayIn = (tz?: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

/** Responsive table (cards on phones via data-label) with an explicit empty state. */
export function Table({ cols, rows, empty, emptyState }: { cols: Array<[string, (r: any) => ReactNode]>; rows: any[]; empty: string; emptyState?: ReactNode }) {
  if (!rows.length) return emptyState ? <>{emptyState}</> : <Empty title={empty} />;
  return (
    // Focusable so a keyboard can scroll a table that is wider than the screen.
    <div className="table-wrap" tabIndex={0} role="region" aria-label={`${cols.slice(0, 3).map(([h]) => h).join(', ')} table`}>
      <table>
        <thead><tr>{cols.map(([h]) => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={r.id ?? i}>{cols.map(([h, f]) => <td key={h} data-label={h}>{f(r)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export const Badge = ({ v }: { v: string }) => <span className={`badge b-${v}`}>{label(v)}</span>;
