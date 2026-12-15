import { useEffect, useRef, useState } from 'react';
import { PROCESS } from '../offers';
import { SERVICES, type Service } from '../services';
import './Services.css';

const Arrow = () => (
  <svg viewBox="0 0 28 18" fill="none" aria-hidden="true">
    <path d="M1 9h25M18 1.5L26 9l-8 7.5" stroke="currentColor" strokeWidth="2.2" />
  </svg>
);

export default function Services() {
  const [open, setOpen] = useState<Service | null>(null);

  return (
    <main className="page svc">
      <div className="wrap">
        <section className="svc-check" aria-labelledby="svc-check-title">
          <div className="svc-check__copy">
            <p className="svc-check__eyebrow">Free bottleneck check</p>
            <h2 id="svc-check-title">Not sure what to fix first?</h2>
            <p>Answer four quick questions about how customers find you and what happens next. You’ll see what’s most likely holding the business back.</p>
          </div>
          <a href="#/quiz" className="svc-check__btn">
            Get my bottleneck <Arrow />
          </a>
        </section>

        <header className="svc-head">
          <div className="eyebrow">Services</div>
          <h1>Ways to work together.</h1>
          <p className="lede">Four starting points, each scoped with you and quoted in a written proposal. Tap one to see what’s included and the thinking behind it.</p>
        </header>

        <ul className="svc-grid">
          {SERVICES.map((s, i) => (
            <li key={s.id}>
              <button type="button" className="svc-card" onClick={() => setOpen(s)} aria-haspopup="dialog">
                <span className="svc-card__num">{String(i + 1).padStart(2, '0')}</span>
                <span className="svc-card__name">{s.name}</span>
                <span className="svc-card__tag">{s.tag}</span>
                <span className="svc-card__more">
                  What’s included &amp; the psychology <Arrow />
                </span>
              </button>
            </li>
          ))}
        </ul>

        <section className="section" aria-labelledby="process-title">
          <h2 id="process-title">From inquiry to proposal</h2>
          <p className="muted" style={{ maxWidth: '38em', margin: '0 0 32px' }}>
            Whichever starting point fits, the process is the same.{' '}
            <a href="#/how-it-works">How it works, in more detail</a>.
          </p>
          <ol className="steps">
            {PROCESS.map(([title, body]) => (
              <li key={title}>
                <h3>{title}</h3>
                <p>{body}</p>
              </li>
            ))}
          </ol>
        </section>
      </div>
      <ServiceDialog service={open} onClose={() => setOpen(null)} />
    </main>
  );
}

/** Native <dialog>: showModal() gives focus trapping, Esc to close and the
 *  backdrop; a click on the backdrop itself closes it too. */
function ServiceDialog({ service, onClose }: { service: Service | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (service && !d.open) d.showModal();
    if (!service && d.open) d.close();
  }, [service]);

  return (
    <dialog
      ref={ref}
      className="svc-dialog"
      aria-labelledby="svc-dialog-title"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {service && (
        <div className="svc-dialog__body">
          <button type="button" className="svc-dialog__close" onClick={onClose} aria-label="Close">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.6" /></svg>
          </button>
          <p className="svc-dialog__eyebrow">Service</p>
          <h2 id="svc-dialog-title">{service.name}</h2>
          <p className="svc-dialog__fit">{service.fit}</p>

          <div className="svc-dialog__cols">
            <section>
              <h3>What I do</h3>
              <ul className="svc-does">
                {service.does.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            </section>
            <section className="svc-psy">
              <h3>The psychology behind it</h3>
              <dl>
                {service.psychology.map((x) => (
                  <div key={x.label}>
                    <dt>{x.label}</dt>
                    <dd>{x.body}</dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>

          <div className="svc-dialog__actions">
            <a href={service.start} className="svc-btn svc-btn--dark" onClick={onClose}>
              Start with this <Arrow />
            </a>
            <a href="#/quiz" className="svc-dialog__alt" onClick={onClose}>
              Not sure? Take the free bottleneck check
            </a>
          </div>
        </div>
      )}
    </dialog>
  );
}
