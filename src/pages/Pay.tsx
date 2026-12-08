import { useCallback, useEffect, useRef, useState } from 'react';
// The /pure entry only injects Stripe.js when loadStripe() is called, so no
// Stripe script loads anywhere on the site except this page, and only once
// the client chooses to pay.
import { loadStripe } from '@stripe/stripe-js/pure';
import type { StripeEmbeddedCheckout } from '@stripe/stripe-js';
import { CONTACT_EMAIL } from '../config';
import { navigate } from '../hooks';
import { fetchPaySession, fetchPaySummary, type PayState, type PaySummary } from '../payApi';

// The private payment page: #/pay/<token>.
//
// Everything shown here comes from EcoDeMarq through this site's own
// /api/pay/* broker. The page sends only the token: never an amount, term
// or mode. Payment success comes only from EcoDeMarq's webhook-verified
// state. Stripe's onComplete callback and the return URL just start
// polling for it.

const TOKEN_KEY = 'mbm-pay-token';
const POLL_MS = 2500;
const POLL_LIMIT = 24;

type View =
  | { kind: 'loading' }
  | { kind: 'state'; state: PayState; summary?: PaySummary; note?: string }
  | { kind: 'checkout'; summary: PaySummary }
  | { kind: 'confirming'; summary?: PaySummary };

function readToken(route: string): string | null {
  const fromPath = route.match(/^\/pay\/([A-Za-z0-9_-]{43})$/)?.[1];
  try {
    if (fromPath) {
      sessionStorage.setItem(TOKEN_KEY, fromPath);
      return fromPath;
    }
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return fromPath ?? null;
  }
}

const money = (cents: number, currency: string) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() }).format(cents / 100);

const date = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export default function Pay({ route }: { route: string }) {
  const isReturn = route === '/pay/return';
  const [token] = useState(() => readToken(route));
  const [view, setView] = useState<View>(isReturn ? { kind: 'confirming' } : { kind: 'loading' });
  const starting = useRef(false);
  const checkoutRef = useRef<StripeEmbeddedCheckout | null>(null);
  const mountRef = useRef<HTMLDivElement | null>(null);
  const pollTimer = useRef<number | undefined>(undefined);

  // Once the token is held for this tab, take it out of the address bar so
  // it isn't left on screen or picked up in a screenshot.
  useEffect(() => {
    if (token && /^\/pay\/[A-Za-z0-9_-]{43}$/.test(route)) {
      history.replaceState(null, '', `${location.pathname}${location.search}#/pay`);
    }
  }, [token, route]);

  const load = useCallback(async () => {
    const res = token ? await fetchPaySummary(token) : ({ state: 'not_found' } as const);
    setView({ kind: 'state', state: res.state, summary: 'summary' in res ? res.summary : undefined });
  }, [token]);

  const retry = () => {
    setView({ kind: 'loading' });
    void load();
  };

  /** Polls EcoDeMarq's webhook-verified state. The caller has already
   *  switched the view to "confirming". */
  const poll = useCallback(
    (initial?: PaySummary) => {
      if (!token) return;
      const step = (summary: PaySummary | undefined, attempt: number) => {
        window.clearTimeout(pollTimer.current);
        pollTimer.current = window.setTimeout(async () => {
          const res = await fetchPaySummary(token);
          if (res.state === 'paid') return setView({ kind: 'state', state: 'paid', summary: res.summary });
          if (res.state === 'payable' && isReturn && attempt === 0) {
            // Back from a redirect-based method without a completed payment.
            return setView({
              kind: 'state',
              state: 'payable',
              summary: res.summary,
              note: 'The payment didn’t go through, and nothing was charged. You can try again.',
            });
          }
          if (res.state === 'processing' || res.state === 'payable' || res.state === 'unavailable') {
            if (attempt + 1 < POLL_LIMIT) return step(res.summary ?? summary, attempt + 1);
            return setView({ kind: 'state', state: 'processing', summary: res.summary ?? summary });
          }
          setView({ kind: 'state', state: res.state, summary: res.summary });
        }, attempt === 0 ? 400 : POLL_MS);
      };
      step(initial, 0);
    },
    [token, isReturn],
  );

  useEffect(() => {
    if (isReturn) poll();
    // Fetching on mount is the external sync this effect exists for; the
    // state update lands after the request resolves, not synchronously.
    // oxlint-disable-next-line react/set-state-in-effect
    else void load();
    return () => {
      window.clearTimeout(pollTimer.current);
      checkoutRef.current?.destroy();
    };
  }, [isReturn, load, poll]);

  const startCheckout = async (summary: PaySummary) => {
    // Guards a double click. The server reuses one open session per
    // deposit, so a reload or a second tab can't create another either.
    if (!token || starting.current) return;
    starting.current = true;
    try {
      const session = await fetchPaySession(token);
      if (session.state !== 'payable' || !session.clientSecret || !session.publishableKey) {
        return setView({ kind: 'state', state: session.state === 'payable' ? 'unavailable' : session.state, summary });
      }
      const stripe = await loadStripe(session.publishableKey);
      if (!stripe) return setView({ kind: 'state', state: 'unavailable', summary });
      setView({ kind: 'checkout', summary });
      const checkout = await stripe.createEmbeddedCheckoutPage({
        clientSecret: session.clientSecret,
        onComplete: () => {
          checkoutRef.current?.destroy();
          checkoutRef.current = null;
          setView({ kind: 'confirming', summary });
          poll(summary);
        },
      });
      checkoutRef.current = checkout;
      // The mount node renders with the 'checkout' view; wait a frame.
      requestAnimationFrame(() => mountRef.current && checkout.mount(mountRef.current));
    } catch {
      setView({ kind: 'state', state: 'unavailable', summary });
    } finally {
      starting.current = false;
    }
  };

  return (
    <main className="page pay">
      <div className="wrap" style={{ maxWidth: 880 }}>
        <div className="eyebrow">Private payment</div>
        <Body view={view} onPay={startCheckout} onRetry={retry} mountRef={mountRef} />
        <p className="note" style={{ marginTop: 40 }}>
          This page is private to your agreement. Payments are processed by Stripe; card details never touch this
          site. Questions? <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
        </p>
      </div>
    </main>
  );
}

function Body({
  view,
  onPay,
  onRetry,
  mountRef,
}: {
  view: View;
  onPay: (s: PaySummary) => void;
  onRetry: () => void;
  mountRef: React.RefObject<HTMLDivElement | null>;
}) {
  if (view.kind === 'loading') {
    return (
      <p className="lede" role="status">
        Loading your payment details…
      </p>
    );
  }

  if (view.kind === 'checkout') {
    return (
      <>
        <h1 style={{ fontSize: 'clamp(34px,4vw,52px)' }}>{view.summary.projectLabel}</h1>
        <SummaryCard summary={view.summary} />
        <div ref={mountRef} className="pay__checkout" aria-label="Secure payment form" />
      </>
    );
  }

  if (view.kind === 'confirming') {
    return (
      <>
        <h1 style={{ fontSize: 'clamp(34px,4vw,52px)' }}>Confirming your payment…</h1>
        <p className="lede" role="status">
          This usually takes a few seconds. Please keep this page open. You won’t be charged twice.
        </p>
      </>
    );
  }

  const { state, summary, note } = view;
  const copy = STATE_COPY[state];
  return (
    <>
      <h1 style={{ fontSize: 'clamp(34px,4vw,52px)' }}>
        {state === 'payable' && summary ? summary.projectLabel : copy.title}
      </h1>
      {note && (
        <p className="pay__notice" role="alert">
          {note}
        </p>
      )}
      <p className="lede" style={{ maxWidth: '36em' }}>
        {copy.body}
      </p>
      {summary && <SummaryCard summary={summary} paid={state === 'paid'} />}
      {state === 'payable' && summary && (
        <button type="button" className="btn btn-primary pay__button" onClick={() => onPay(summary)}>
          Pay {money(summary.dueTodayCents, summary.currency)} now
        </button>
      )}
      {(state === 'unavailable' || state === 'not_signed') && (
        <button type="button" className="btn btn-ghost pay__button" onClick={onRetry}>
          {state === 'not_signed' ? 'I’ve signed, check again' : 'Try again'}
        </button>
      )}
      {(state === 'expired' || state === 'not_found' || state === 'closed') && (
        <p style={{ marginTop: 24 }}>
          <a href={`mailto:${CONTACT_EMAIL}?subject=Payment%20link`} className="text-link">
            Email for a new link
          </a>{' '}
          <span className="muted">or </span>
          <a href="#/" onClick={() => navigate('/')}>
            go to the homepage
          </a>
        </p>
      )}
    </>
  );
}

const STATE_COPY: Record<PayState, { title: string; body: string }> = {
  payable: {
    title: 'Your payment',
    body: 'Review the amount due today and the agreed schedule, then pay securely below.',
  },
  processing: {
    title: 'Payment processing',
    body: 'Your payment was submitted and is being confirmed. Some payment methods take a few days. You don’t need to pay again: this page will show the confirmation once it arrives.',
  },
  paid: {
    title: 'Payment received',
    body: 'Thank you, your payment is confirmed. Cristopher will countersign the agreement next, and you’ll receive the completed copy.',
  },
  not_signed: {
    title: 'Sign the agreement first',
    body: 'This payment opens once the agreement is signed. Finish signing from the email you received, then come back to this page.',
  },
  expired: {
    title: 'This payment link has expired',
    body: 'For your security, payment links stop working after a while. Nothing has been charged. Email for a fresh link.',
  },
  closed: {
    title: 'This payment link is no longer active',
    body: 'This agreement is no longer open for payment. If you think that’s a mistake, get in touch.',
  },
  not_found: {
    title: 'This payment link isn’t valid',
    body: 'Check that you opened the complete link from your email. A newer link may have replaced this one.',
  },
  unavailable: {
    title: 'Payments are temporarily unavailable',
    body: 'Nothing has been charged. Please try again in a few minutes, or email and we’ll sort it out.',
  },
};

function SummaryCard({ summary, paid = false }: { summary: PaySummary; paid?: boolean }) {
  const { currency } = summary;
  return (
    <section className="card pay__summary" aria-label="Payment summary">
      <dl>
        <div>
          <dt>{paid ? 'Paid today' : 'Due today'}</dt>
          <dd className="pay__due">{money(summary.dueTodayCents, currency)}</dd>
        </div>
        {summary.totalCents !== null && (
          <div>
            <dt>Agreement total</dt>
            <dd>{money(summary.totalCents, currency)}</dd>
          </div>
        )}
        <div>
          <dt>Currency</dt>
          <dd>{currency.toUpperCase()}</dd>
        </div>
      </dl>
      {summary.schedule.length > 0 && (
        <>
          <h2 className="eyebrow" style={{ fontSize: 12, margin: '22px 0 10px' }}>
            Remaining schedule
          </h2>
          <table className="pay__schedule">
            <thead>
              <tr>
                <th scope="col">Payment</th>
                <th scope="col">Due</th>
                <th scope="col">Amount</th>
              </tr>
            </thead>
            <tbody>
              {summary.schedule.map((item) => (
                <tr key={`${item.label}-${item.due}`}>
                  <td>{item.label}</td>
                  <td>{item.due ? date(item.due) : summary.kind === 'retainer' ? 'Monthly' : 'To be scheduled'}</td>
                  <td>{money(item.amountCents, currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {summary.kind === 'installment_plan' && (
            <p className="note" style={{ margin: '12px 0 0' }}>
              As set out in your signed agreement, later payments are charged to the payment method you use today.
            </p>
          )}
        </>
      )}
    </section>
  );
}
