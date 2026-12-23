import { cloneElement, useContext, useEffect, useId, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { Field, get, navigate, post, useAction } from './lib';
import { AuthBrand } from './ui/brand';

// Partner Login: sign-in, invitation-based account setup and password
// reset, shared by the ops app and the client portal. Every step runs on
// the server: the browser never holds an IdP session, only a single-step
// token, and the session cookie (HttpOnly) is issued only after the
// authenticator code is verified. Passwords go from these forms to the
// server and on to the IdP; they are never stored or logged here.

type Enroll = { pending: string; factorId: string; uri: string; qrSvg: string | null };

// #89: the ops sign-in pages use the Partner Login mockup
// (docs/design/mockups/partner-login-mobile.html): wordmark, large title,
// grey subtitle, one white field group (label left, input right), a dark
// Continue button and blue text links. The client portal passes no brand
// and keeps its own look (DESIGN.md 4.5). Inputs keep their autocomplete,
// names and form submit, so password managers and iOS autofill still work.
const useIos = () => useContext(AuthBrand) != null;
// The iOS classes come from ui/ios.css, which only the ops app loads (via
// ops.css); this file is shared with the portal, so it doesn't import it.
const FieldGroup = ({ children }: { children: ReactNode }) => <div className="ios-fields">{children}</div>;
const FieldRow = ({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) => <div className="ios-field"><label htmlFor={htmlFor}>{label}</label>{children}</div>;
const KvRow = ({ k, v }: { k: string; v: ReactNode }) => <li className="ios-row"><span className="ios-tx"><span className="ios-tx-a">{k}</span></span><span className="ios-val">{v}</span></li>;

function AuthPage({ title, sub, eyebrow = 'Made by Marq', foot, children }: { title: string; sub?: ReactNode; eyebrow?: string; foot?: ReactNode; children: ReactNode }) {
  const brand = useContext(AuthBrand);
  if (brand) {
    return (
      <div className="ios ios-auth">
        <main id="main" className="ios-auth-col">
          <div className="ios-auth-brand">{brand}</div>
          <h1 className="ios-auth-title">{title}</h1>
          {sub ? <p className="ios-auth-sub">{sub}</p> : null}
          {children}
          {foot ? <p className="ios-auth-foot">{foot}</p> : null}
        </main>
      </div>
    );
  }
  return (
    <div className="auth">
      <main id="main" className="auth-card">
        <p className="brand">{eyebrow}</p>
        <h1>{title}</h1>
        {sub ? <p>{sub}</p> : null}
        {children}
        {foot ? <p className="auth-foot">{foot}</p> : null}
      </main>
    </div>
  );
}

/** Fields: one grouped list on ops (hints as a footnote under it), plain stacked fields on the portal. */
function Fields({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  if (!useIos()) return <>{children}</>;
  return <><FieldGroup>{children}</FieldGroup>{hint ? <p className="ios-auth-hint">{hint}</p> : null}</>;
}
/** One field. On ops the row shows a short label (`short`) and the input keeps the full name as its accessible name. */
function In({ label, short, hint, placeholder, children }: { label: string; short?: string; hint?: string; placeholder?: string; children: ReactElement<Record<string, unknown>> }) {
  const id = useId();
  if (!useIos()) return <Field label={label} hint={hint}>{children}</Field>;
  const shown = short ?? label;
  return <FieldRow label={shown} htmlFor={id}>{cloneElement(children, { id, placeholder, ...(shown !== label ? { 'aria-label': label } : {}) })}</FieldRow>;
}
function Go({ busy, children, onClick, type = 'submit' }: { busy?: boolean; children: ReactNode; onClick?: () => void; type?: 'submit' | 'button' }) {
  return <button type={type} className={useIos() ? 'ios-go' : undefined} disabled={busy} onClick={onClick}>{children}</button>;
}
function TextLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return <button type="button" className={useIos() ? 'ios-auth-link' : 'link'} onClick={onClick}>{children}</button>;
}
function GoLink({ href, children }: { href: string; children: ReactNode }) {
  return <a className={useIos() ? 'ios-go' : 'button'} href={href}>{children}</a>;
}
function Form({ onSubmit, children }: { onSubmit: (e: FormEvent) => void; children: ReactNode }) {
  return <form onSubmit={onSubmit} className={useIos() ? 'ios-auth-form' : 'stack'}>{children}</form>;
}
function Box({ children }: { children: ReactNode }) {
  return <div className={useIos() ? 'ios-auth-box' : 'stack'}>{children}</div>;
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
  const ios = useIos();
  return mode === 'fixture' ? <p className={`note warn${ios ? ' ios-auth-note' : ''}`}>Fixture sign-in: local test accounts only.</p> : null;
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
  const ios = useIos();
  return (
    <Form onSubmit={submit}>
      {enroll ? (
        <div className={ios ? 'ios-auth-text' : 'stack'}>
          <p>Set up two-step sign-in. In your authenticator app, add an account {enroll.qrSvg?.startsWith('data:image/svg+xml') ? 'by scanning this code or ' : ''}with the setup key below, then enter the 6-digit code it shows.</p>
          {enroll.qrSvg?.startsWith('data:image/svg+xml') ? <img className="qr" src={enroll.qrSvg} alt="Authenticator QR code" /> : null}
          {key ? <p className="mono small break">Setup key: {key}</p> : <p className="mono small break">{enroll.uri}</p>}
        </div>
      ) : <p className={ios ? 'ios-auth-text' : undefined}>Enter the 6-digit code from your authenticator app.</p>}
      <Fields>
        <In label="Authenticator code" short="Code" placeholder={ios ? '6 digits' : undefined}>
          <input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
        </In>
      </Fields>
      <Go busy={a.busy}>{a.busy ? 'Verifying…' : 'Verify and sign in'}</Go>
      <TextLink onClick={onRestart}>Start over</TextLink>
      {ios && a.node ? <div className="ios-auth-msg">{a.node}</div> : a.node}
    </Form>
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

  const ios = useIos();
  if (authMode === 'loading') return <AuthPage title={title}><p role="status" className={ios ? 'ios-auth-text' : undefined}>Loading…</p></AuthPage>;
  const recover = step.k === 'recover';
  return (
    <AuthPage title={recover ? 'Reset your password' : title} sub={ios && step.k === 'password' ? 'Sign in to Made by Marq ops' : undefined} foot="Access is by invitation only.">
      <FixtureNote mode={authMode} />
      {step.k === 'password' ? (
        <Form onSubmit={submitPassword}>
          <Fields>
            <In label={identifierLabel} short={ios ? 'Username' : undefined} placeholder={ios ? identifierLabel : undefined}>
              <input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
            </In>
            <In label="Password" placeholder={ios ? 'Required' : undefined}>
              <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            </In>
          </Fields>
          <Go busy={a.busy}>{a.busy ? 'Checking…' : 'Continue'}</Go>
          <TextLink onClick={() => { setStep({ k: 'recover' }); a.setMsg(null); }}>{ios ? 'Forgot password?' : 'Forgot your password?'}</TextLink>
        </Form>
      ) : recover ? (
        sent ? (
          <Box><p className={`note ok${ios ? ' ios-auth-note' : ''}`} role="status">{sent}</p><TextLink onClick={restart}>Back to sign in</TextLink></Box>
        ) : (
          <Form onSubmit={submitRecover}>
            <p className={ios ? 'ios-auth-text' : undefined}>Enter your {identifierLabel.toLowerCase()}. If the account exists, we email a reset link to the address on file.</p>
            <Fields>
              <In label={identifierLabel} short={ios ? 'Username' : undefined} placeholder={ios ? identifierLabel : undefined}>
                <input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
              </In>
            </Fields>
            <Go busy={a.busy}>{a.busy ? 'Sending…' : 'Send reset link'}</Go>
            <TextLink onClick={restart}>Back to sign in</TextLink>
          </Form>
        )
      ) : step.k === 'verify' ? (
        <CodeStep factorId={step.factorId} pending={step.pending} onDone={onDone} onRestart={restart} />
      ) : (
        <CodeStep enroll={step.e} factorId={step.e.factorId} pending={step.e.pending} onDone={onDone} onRestart={restart} />
      )}
      {step.k === 'password' || recover ? (ios && a.node ? <div className="ios-auth-msg">{a.node}</div> : a.node) : null}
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
  const ios = useIos();
  useEffect(() => {
    post<{ email: string; username: string | null; role: string }>('/api/auth/invitation', { token }).then(setInv, (e: Error) => setInv({ error: e.message }));
  }, [token]);

  if (mode === 'signin') return <SignIn onDone={onDone} title="Sign in to accept your invitation" />;
  if (inv === 'loading' || authMode === 'loading') return <AuthPage title="Set up your account"><p role="status" className={ios ? 'ios-auth-text' : undefined}>Checking your link…</p></AuthPage>;
  if ('error' in inv) {
    return (
      <AuthPage title="Set up your account">
        <p className={`note err${ios ? ' ios-auth-note' : ''}`} role="alert">{inv.error}</p>
        <TextLink onClick={() => setMode('signin')}>I already have an account: sign in</TextLink>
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

  const access = inv.role === 'owner' ? 'Owner' : inv.role;
  return (
    <AuthPage title="Set up your account">
      <FixtureNote mode={authMode} />
      {ios ? (
        <div className="ios-auth-kv">
          <ul className="ios-list" aria-label="Invitation">
            {inv.username ? <KvRow k="Username" v={<span className="mono">{inv.username}</span>} /> : null}
            <KvRow k="Email on file" v={inv.email} />
            <KvRow k="Access" v={access} />
          </ul>
        </div>
      ) : (
        <ul className="kv small">
          {inv.username ? <li><span className="muted">Username</span><strong className="mono">{inv.username}</strong></li> : null}
          <li><span className="muted">Email on file</span><span>{inv.email}</span></li>
          <li><span className="muted">Access</span><span>{access}</span></li>
        </ul>
      )}
      {step.k === 'password' ? (
        <Form onSubmit={submit}>
          <p className={ios ? 'ios-auth-text' : undefined}>Confirm your email, then choose a password only you know. The password is sent once to the sign-in service and never shown or stored by this app. This link creates one account only.</p>
          {/* Hidden username field so password managers save the pair. */}
          <input type="text" name="username" autoComplete="username" value={inv.username ?? ''} readOnly hidden />
          <Fields hint="Use the address this invitation was sent to. Passwords need at least 12 characters; a passphrase works well.">
            <In label="Email address" short="Email" hint="The address this invitation was sent to." placeholder={ios ? 'Invitation email' : undefined}><input type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} required value={email} onChange={(e) => setEmail(e.target.value)} /></In>
            <In label="New password" short="Password" hint="At least 12 characters. A passphrase works well." placeholder={ios ? 'At least 12 characters' : undefined}><input type="password" autoComplete="new-password" minLength={12} required value={password} onChange={(e) => setPassword(e.target.value)} /></In>
            <In label="Confirm new password" short="Confirm" placeholder={ios ? 'Required' : undefined}><input type="password" autoComplete="new-password" minLength={12} required value={confirm} onChange={(e) => setConfirm(e.target.value)} /></In>
          </Fields>
          <Go busy={a.busy}>{a.busy ? 'Creating…' : 'Create account'}</Go>
          <TextLink onClick={() => setMode('signin')}>I already have an account: sign in</TextLink>
        </Form>
      ) : step.k === 'confirm_email' ? (
        <Box>
          <p className={`note ok${ios ? ' ios-auth-note' : ''}`} role="status">Account created. Confirm the email we just sent to {inv.email}, then come back to this same link and sign in.</p>
          <Go type="button" onClick={() => setMode('signin')}>Sign in</Go>
        </Box>
      ) : (
        <CodeStep enroll={step.e} factorId={step.e.factorId} pending={step.e.pending} onRestart={() => setMode('signin')}
          onDone={async () => { await post('/api/team/claim', { token }); navigate('/app/overview', true); onDone(); }} />
      )}
      {step.k === 'password' ? (ios && a.node ? <div className="ios-auth-msg">{a.node}</div> : a.node) : null}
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
  const ios = useIos();

  if (!recovery.token) {
    return (
      <AuthPage title="Reset your password">
        <p className={`note err${ios ? ' ios-auth-note' : ''}`} role="alert">{recovery.error ?? 'This reset link is not valid or has already been used.'} Request a new one from the sign-in page.</p>
        <GoLink href="/login">Go to sign in</GoLink>
      </AuthPage>
    );
  }
  if (done) {
    return (
      <AuthPage title="Password updated">
        <p className={`note ok${ios ? ' ios-auth-note' : ''}`} role="status">Your password was changed and every existing session was signed out.</p>
        <GoLink href="/login">Sign in</GoLink>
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
      <Form onSubmit={submit}>
        <Fields hint="Passwords need at least 12 characters. The authenticator code is required if two-step sign-in is set up on this account.">
          <In label="New password" short="Password" hint="At least 12 characters." placeholder={ios ? 'At least 12 characters' : undefined}><input type="password" autoComplete="new-password" minLength={12} required value={password} onChange={(e) => setPassword(e.target.value)} /></In>
          <In label="Confirm new password" short="Confirm" placeholder={ios ? 'Required' : undefined}><input type="password" autoComplete="new-password" minLength={12} required value={confirm} onChange={(e) => setConfirm(e.target.value)} /></In>
          <In label="Authenticator code" short="Code" hint="Required if two-step sign-in is set up on this account." placeholder={ios ? 'If set up' : undefined}>
            <input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          </In>
        </Fields>
        <Go busy={a.busy}>{a.busy ? 'Saving…' : 'Save new password'}</Go>
      </Form>
      {ios && a.node ? <div className="ios-auth-msg">{a.node}</div> : a.node}
    </AuthPage>
  );
}
