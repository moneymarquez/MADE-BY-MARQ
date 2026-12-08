import { useEffect, useState, type FormEvent } from 'react';
import { Field, get, post, useAction } from './lib';

// Sign-in shared by the ops app and the client portal: password, then a
// verified authenticator code (enrolment on first sign-in). A session cookie
// is only issued after the code is verified.

export function SignIn({ onDone, claimPending = false, title = 'Made by Marq · Operations' }: { onDone: () => void; claimPending?: boolean; title?: string }) {
  const [step, setStep] = useState<{ k: 'password' } | { k: 'verify'; pending: string; factors: Array<{ id: string }> } | { k: 'enroll'; pending: string; factorId?: string; uri?: string }>({ k: 'password' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [mode, setMode] = useState<string | null>(null);
  const a = useAction();
  useEffect(() => { get<{ mode: string }>('/api/auth/config').then((c) => setMode(c.mode), () => setMode(null)); }, []);

  const submitPassword = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      const r = await post<{ next: 'verify' | 'enroll'; pending: string; factors: Array<{ id: string }> }>('/api/auth/login', { email, password });
      if (r.next === 'enroll') {
        const en = await post<{ factorId: string; uri: string }>('/api/auth/mfa/enroll', { pending: r.pending });
        setStep({ k: 'enroll', pending: r.pending, factorId: en.factorId, uri: en.uri });
      } else setStep({ k: 'verify', pending: r.pending, factors: r.factors });
      setCode('');
    });
  };
  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    if (step.k === 'password') return;
    const factorId = step.k === 'verify' ? step.factors[0]?.id : step.factorId;
    void a.run(async () => {
      await post('/api/auth/mfa/verify', { pending: step.pending, factorId, code, purpose: 'login' });
      onDone();
    });
  };

  return (
    <main id="main" className="center narrow">
      <p className="brand">{title}</p>
      <h1>Sign in</h1>
      {claimPending ? <p className="note">Sign in (or ask the owner for an account) to accept your invitation.</p> : null}
      {mode === 'fixture' ? <p className="note warn">Fixture sign-in: local test accounts only. Codes are printed in the server log.</p> : null}
      {step.k === 'password' ? (
        <form onSubmit={submitPassword} className="stack">
          <Field label="Email"><input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label="Password"><input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <button type="submit" disabled={a.busy}>{a.busy ? 'Checking…' : 'Continue'}</button>
        </form>
      ) : (
        <form onSubmit={submitCode} className="stack">
          {step.k === 'enroll' ? (
            <>
              <p>Set up an authenticator app. Add this account with the setup key, then enter the 6-digit code.</p>
              <p className="mono small break">{step.uri}</p>
            </>
          ) : <p>Enter the 6-digit code from your authenticator app.</p>}
          <Field label="Authenticator code">
            <input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <button type="submit" disabled={a.busy}>{a.busy ? 'Verifying…' : 'Verify and sign in'}</button>
          <button type="button" className="link" onClick={() => setStep({ k: 'password' })}>Start over</button>
        </form>
      )}
      {a.node}
    </main>
  );
}

