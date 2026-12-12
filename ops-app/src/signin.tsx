import { useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Field, get, navigate, post, useAction } from './lib';
import { AuthBrand } from './ui/brand';

// Partner Login: sign-in, invitation-based account setup and password
// reset, shared by the ops app and the client portal. Every step runs on
// the server: the browser never holds an IdP session, only a single-step
// token, and the session cookie (HttpOnly) is issued only after the
// authenticator code is verified. Passwords go from these forms to the
// server and on to the IdP; they are never stored or logged here.

type Enroll = { pending: string; factorId: string; uri: string; qrSvg: string | null };

function AuthPage({ title, eyebrow = 'Made by Marq', children }: { title: string; eyebrow?: string; children: ReactNode }) {
  const brand = useContext(AuthBrand);
  return (
    <div className="auth">
      <main id="main" className="auth-card">
        {brand ?? <p className="brand">{eyebrow}</p>}
        <h1>{title}</h1>
        {children}
      </main>
    </div>
  );
}

/** The sign-in mode ('fixture' or the IdP's), or 'loading' until the server
 *  answers (null if it can't). The forms wait for it, so the fixture note
 *  never appears above a form someone is already filling in: the card is
 *  centered, and a late note would move the button under the pointer. */
function useAuthMode(): string | null | 'loading' {
  const [mode, setMode] = useState<string | null | 'loading'>('loading');
  useEffect(() => { get<{ mode: string }>('/api/auth/config').then((c) => setMode(c.mode), () => setMode(null)); }, []);
  return mode;
}

function FixtureNote({ mode }: { mode: string | null | 'loading' }) {
  return mode === 'fixture' ? <p className="note warn">Fixture sign-in: local test accounts only.</p> : null;
}

/** The setup key, the part of the otpauth URI an authenticator app asks for. */
const setupKey = (uri: string) => /[?&]secret=([A-Z2-7=]+)/i.exec(uri)?.[1] ?? null;

function CodeStep({ enroll, factorId, pending, onDone, onRestart }: { enroll?: Enroll; factorId: string; pending: string; onDone: () => Promise<void> | void; onRestart: () => void }) {
  const [code, setCode] = useState('');
  const a = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      await post('/api/auth/mfa/verify', { pending, factorId, code, purpose: 'login' });
      await onDone();
    });
  };
  const key = enroll ? setupKey(enroll.uri) : null;
  return (
    <form onSubmit={submit} className="stack">
      {enroll ? (
        <>
          <p>Set up two-step sign-in. In your authenticator app, add an account {enroll.qrSvg?.startsWith('data:image/svg+xml') ? 'by scanning this code or ' : ''}with the setup key below, then enter the 6-digit code it shows.</p>
          {enroll.qrSvg?.startsWith('data:image/svg+xml') ? <img className="qr" src={enroll.qrSvg} alt="Authenticator QR code" /> : null}
          {key ? <p className="mono small break">Setup key: {key}</p> : <p className="mono small break">{enroll.uri}</p>}
        </>
      ) : <p>Enter the 6-digit code from your authenticator app.</p>}
      <Field label="Authenticator code">
        <input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
      </Field>
      <button type="submit" disabled={a.busy}>{a.busy ? 'Verifying…' : 'Verify and sign in'}</button>
      <button type="button" className="link" onClick={onRestart}>Start over</button>
      {a.node}
    </form>
  );
}

export function SignIn({ onDone, title = 'Partner Login', identifierLabel = 'Username or email' }: { onDone: () => void; title?: string; identifierLabel?: string }) {
  const [step, setStep] = useState<{ k: 'password' } | { k: 'recover' } | { k: 'verify'; pending: string; factorId: string } | { k: 'enroll'; e: Enroll }>({ k: 'password' });
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const a = useAction();
  const authMode = useAuthMode();

  const submitPassword = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      const r = await post<{ next: 'verify' | 'enroll'; pending: string; factors: Array<{ id: string }> }>('/api/auth/login', { identifier, password });
      setPassword('');
      if (r.next === 'enroll') {
        const en = await post<{ factorId: string; uri: string; qrSvg: string | null }>('/api/auth/mfa/enroll', { pending: r.pending });
        setStep({ k: 'enroll', e: { pending: r.pending, ...en } });
      } else setStep({ k: 'verify', pending: r.pending, factorId: r.factors[0]?.id });
    });
  };
  const submitRecover = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      const r = await post<{ message: string }>('/api/auth/recover', { identifier });
      setSent(r.message);
    });
  };
  const restart = () => { setStep({ k: 'password' }); setSent(null); a.setMsg(null); };

  if (authMode === 'loading') return <AuthPage title={title}><p role="status">Loading…</p></AuthPage>;
  return (
    <AuthPage title={step.k === 'recover' ? 'Reset your password' : title}>
      <FixtureNote mode={authMode} />
      {step.k === 'password' ? (
        <form onSubmit={submitPassword} className="stack">
          <Field label={identifierLabel}><input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={identifier} onChange={(e) => setIdentifier(e.target.value)} /></Field>
          <Field label="Password"><input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <button type="submit" disabled={a.busy}>{a.busy ? 'Checking…' : 'Continue'}</button>
          <button type="button" className="link" onClick={() => { setStep({ k: 'recover' }); a.setMsg(null); }}>Forgot your password?</button>
        </form>
      ) : step.k === 'recover' ? (
        sent ? (
          <div className="stack"><p className="note ok" role="status">{sent}</p><button type="button" className="link" onClick={restart}>Back to sign in</button></div>
        ) : (
          <form onSubmit={submitRecover} className="stack">
            <p>Enter your {identifierLabel.toLowerCase()}. If the account exists, we email a reset link to the address on file.</p>
            <Field label={identifierLabel}><input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={identifier} onChange={(e) => setIdentifier(e.target.value)} /></Field>
            <button type="submit" disabled={a.busy}>{a.busy ? 'Sending…' : 'Send reset link'}</button>
            <button type="button" className="link" onClick={restart}>Back to sign in</button>
          </form>
        )
      ) : step.k === 'verify' ? (
        <CodeStep factorId={step.factorId} pending={step.pending} onDone={onDone} onRestart={restart} />
      ) : (
        <CodeStep enroll={step.e} factorId={step.e.factorId} pending={step.e.pending} onDone={onDone} onRestart={restart} />
      )}
      {step.k === 'password' || step.k === 'recover' ? a.node : null}
      <p className="auth-foot">Access is by invitation only.</p>
    </AuthPage>
  );
}

/** First-time setup from an invitation link (/login#/claim/<token>): the
 *  invitee chooses a password privately, enrolls an authenticator, and the
 *  invitation is claimed in the same flow. The account's email comes from
 *  the invitation, not from this form. */
export function AccountSetup({ token, onDone }: { token: string; onDone: () => void }) {
  const [inv, setInv] = useState<{ email: string; username: string | null; role: string } | 'loading' | { error: string }>('loading');
  const [mode, setMode] = useState<'setup' | 'signin'>('setup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [step, setStep] = useState<{ k: 'password' } | { k: 'confirm_email' } | { k: 'enroll'; e: Enroll }>({ k: 'password' });
  const a = useAction();
  const authMode = useAuthMode();
  useEffect(() => {
    post<{ email: string; username: string | null; role: string }>('/api/auth/invitation', { token }).then(setInv, (e: Error) => setInv({ error: e.message }));
  }, [token]);

  if (mode === 'signin') return <SignIn onDone={onDone} title="Sign in to accept your invitation" />;
  if (inv === 'loading' || authMode === 'loading') return <AuthPage title="Set up your account"><p role="status">Checking your link…</p></AuthPage>;
  if ('error' in inv) {
    return (
      <AuthPage title="Set up your account">
        <p className="note err" role="alert">{inv.error}</p>
        <button type="button" className="link" onClick={() => setMode('signin')}>I already have an account: sign in</button>
      </AuthPage>
    );
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) {
      a.setMsg({ ok: false, text: 'The two passwords do not match.' });
      return;
    }
    void a.run(async () => {
      const r = await post<{ next: 'enroll' | 'confirm_email'; pending?: string }>('/api/auth/signup', { token, email, password });
      setPassword('');
      setConfirm('');
      if (r.next === 'confirm_email') return setStep({ k: 'confirm_email' });
      const en = await post<{ factorId: string; uri: string; qrSvg: string | null }>('/api/auth/mfa/enroll', { pending: r.pending });
      setStep({ k: 'enroll', e: { pending: r.pending!, ...en } });
    });
  };

  return (
    <AuthPage title="Set up your account">
      <FixtureNote mode={authMode} />
      <ul className="kv small">
        {inv.username ? <li><span className="muted">Username</span><strong className="mono">{inv.username}</strong></li> : null}
        <li><span className="muted">Email on file</span><span>{inv.email}</span></li>
        <li><span className="muted">Access</span><span>{inv.role === 'owner' ? 'Owner' : inv.role}</span></li>
      </ul>
      {step.k === 'password' ? (
        <form onSubmit={submit} className="stack">
          <p>Confirm your email, then choose a password only you know. The password is sent once to the sign-in service and never shown or stored by this app. This link creates one account only.</p>
          {/* Hidden username field so password managers save the pair. */}
          <input type="text" name="username" autoComplete="username" value={inv.username ?? ''} readOnly hidden />
          <Field label="Email address" hint="The address this invitation was sent to."><input type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label="New password" hint="At least 12 characters. A passphrase works well."><input type="password" autoComplete="new-password" minLength={12} required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <Field label="Confirm new password"><input type="password" autoComplete="new-password" minLength={12} required value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
          <button type="submit" disabled={a.busy}>{a.busy ? 'Creating…' : 'Create account'}</button>
          <button type="button" className="link" onClick={() => setMode('signin')}>I already have an account: sign in</button>
        </form>
      ) : step.k === 'confirm_email' ? (
        <div className="stack">
          <p className="note ok" role="status">Account created. Confirm the email we just sent to {inv.email}, then come back to this same link and sign in.</p>
          <button type="button" onClick={() => setMode('signin')}>Sign in</button>
        </div>
      ) : (
        <CodeStep enroll={step.e} factorId={step.e.factorId} pending={step.e.pending} onRestart={() => setMode('signin')}
          onDone={async () => { await post('/api/team/claim', { token }); navigate('/app/overview', true); onDone(); }} />
      )}
      {step.k === 'password' ? a.node : null}
    </AuthPage>
  );
}

/** Target of the IdP's recovery email. The recovery token arrives in the
 *  URL fragment; it is read once and removed from the address bar. */
export function ResetPassword() {
  const [recovery] = useState(() => {
    const f = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    return { token: f.get('type') === 'recovery' ? f.get('access_token') : null, error: f.get('error_description') };
  });
  useEffect(() => { window.history.replaceState(null, '', '/reset-password'); }, []);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [done, setDone] = useState(false);
  const a = useAction();

  if (!recovery.token) {
    return (
      <AuthPage title="Reset your password">
        <p className="note err" role="alert">{recovery.error ?? 'This reset link is not valid or has already been used.'} Request a new one from the sign-in page.</p>
        <a className="button" href="/login">Go to sign in</a>
      </AuthPage>
    );
  }
  if (done) {
    return (
      <AuthPage title="Password updated">
        <p className="note ok" role="status">Your password was changed and every existing session was signed out.</p>
        <a className="button" href="/login">Sign in</a>
      </AuthPage>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) {
      a.setMsg({ ok: false, text: 'The two passwords do not match.' });
      return;
    }
    void a.run(async () => {
      await post('/api/auth/reset', { recovery: recovery.token, password, ...(code ? { code } : {}) });
      setDone(true);
    });
  };
  return (
    <AuthPage title="Choose a new password">
      <form onSubmit={submit} className="stack">
        <Field label="New password" hint="At least 12 characters."><input type="password" autoComplete="new-password" minLength={12} required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <Field label="Confirm new password"><input type="password" autoComplete="new-password" minLength={12} required value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
        <Field label="Authenticator code" hint="Required if two-step sign-in is set up on this account.">
          <input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <button type="submit" disabled={a.busy}>{a.busy ? 'Saving…' : 'Save new password'}</button>
      </form>
      {a.node}
    </AuthPage>
  );
}
