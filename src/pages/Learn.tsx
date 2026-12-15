import { useRef, useState, type FormEvent } from 'react';
import { sendSignup } from '../signupApi';
import { ARTICLES, AUTHOR, NEWS, NOTES, TOPIC_LABEL, findArticle, type Article, type Block } from '../learn';
import { LEARN_IMAGES } from '../learnImages';
import './Learn.css';

type Filter = 'all' | 'news' | 'seo' | 'design' | 'automation';
const TABS: [Filter, string][] = [
  ['all', 'All'],
  ['news', 'News'],
  ['seo', 'Local Search'],
  ['design', 'Design'],
  ['automation', 'Automation'],
];

const LEAD_ID = 'ai-clicks-go-to-websites';
const href = (a: Article) => '#/learn/' + a.id;

function jumpToSubscribe() {
  const el = document.getElementById('subscribe');
  if (!el) return;
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'center' });
  document.getElementById('jr-email')?.focus({ preventScroll: true });
}

function Photo({ id, eager, ratio }: { id: string; eager?: boolean; ratio: '16-9' | '4-3' }) {
  const img = LEARN_IMAGES[id];
  if (!img) return null;
  return (
    <span className={'jr-photo jr-photo--' + ratio}>
      <img
        src={img.src}
        alt={img.alt}
        width={img.width}
        height={img.height}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
        {...(eager ? { fetchPriority: 'high' as const } : {})}
      />
    </span>
  );
}

function Meta({ a }: { a: Article }) {
  return (
    <p className="jr-meta">
      {a.kind === 'news' && a.source ? (
        <>
          <span>{a.date}</span>
          <span>{a.sourceShort ?? a.source}</span>
        </>
      ) : (
        <>
          <span>{TOPIC_LABEL[a.topic]}</span>
          <span>{a.minutes} min read</span>
        </>
      )}
    </p>
  );
}

function Newsletter() {
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState('');
  const [state, setState] = useState<'idle' | 'bad' | 'sending' | 'done' | 'error'>('idle');
  const [message, setMessage] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (state === 'sending') return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) {
      setState('bad');
      return;
    }
    setState('sending');
    const r = await sendSignup('/api/newsletter', { email: email.trim(), website });
    if (r.ok) setState('done');
    else if (r.kind === 'invalid') setState('bad');
    else {
      setMessage(r.error);
      setState('error');
    }
  };
  return (
    <section id="subscribe" className="jr-news" aria-labelledby="jr-news-h">
      <div className="jr-news__copy">
        <p className="jr-kicker">
          <span className="jr-kicker__rule" aria-hidden="true" />
          The newsletter
        </p>
        <h2 id="jr-news-h">Get the dispatch.</h2>
        <p>One short note when something actually changes in local search, web design, or automation. No fluff, no weekly spam.</p>
      </div>
      <form className="jr-news__form" onSubmit={submit} noValidate>
        <label htmlFor="jr-email" className="jr-sr">Email address</label>
        <div className="jr-news__row">
          <input
            id="jr-email"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="you@yourbusiness.com"
            value={email}
            aria-invalid={state === 'bad' || undefined}
            disabled={state === 'done'}
            aria-describedby="jr-news-note"
            onChange={(e) => {
              setEmail(e.target.value);
              if (state !== 'idle') setState('idle');
            }}
          />
          <button type="submit" disabled={state === 'sending'} aria-busy={state === 'sending' || undefined}>
            {state === 'sending' ? 'Sending…' : <>Subscribe <span aria-hidden="true">→</span></>}
          </button>
        </div>
        {/* Hidden from people; bots fill it in. */}
        <div className="jr-hp" aria-hidden="true">
          <label>
            Website
            <input type="text" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
          </label>
        </div>
        <p id="jr-news-note" className="jr-news__note" role="status" data-state={state}>
          {state === 'done'
            ? 'You’re on the list. The next dispatch will land in your inbox.'
            : state === 'bad'
              ? 'That email doesn’t look right. Check it and try again.'
              : state === 'error'
                ? message
                : ' '}
        </p>
      </form>
    </section>
  );
}

function Numbers() {
  return (
    <section className="jr-band" aria-labelledby="jr-band-h">
      <div className="wrap">
        <p className="jr-band__kicker" id="jr-band-h">From this month’s lead study · Localo (Dec 2026)</p>
        <ul className="jr-band__grid">
          <li>
            <span className="jr-band__num">16.1%</span>
            <span className="jr-band__txt">of Google clicks to the local sites Localo tracks came from AI answers in the week of Nov 23–29, up from 4.8% in May.</span>
          </li>
          <li>
            <span className="jr-band__num">89.9%</span>
            <span className="jr-band__txt">of those AI clicks went straight to a page on the business’s own website. Only 10.1% came through the Business Profile link.</span>
          </li>
          <li>
            <span className="jr-band__num">79.9%</span>
            <span className="jr-band__txt">came from phones, so the first thing most of them see is your site on a small screen.</span>
          </li>
        </ul>
        <p className="jr-band__foot">
          <span>89,199 AI clicks, May 18 to Nov 30, 2026. Sites on Localo’s platform only.</span>
          <a href={'#/learn/' + LEAD_ID}>Read the full breakdown <span aria-hidden="true">→</span></a>
        </p>
      </div>
    </section>
  );
}

export default function Learn() {
  const [filter, setFilter] = useState<Filter>('all');
  const ok = (a: Article) => filter === 'all' || (filter === 'news' ? a.kind === 'news' : a.topic === filter);
  const news = NEWS.filter(ok);
  const notes = NOTES.filter(ok);
  const lead = news[0];
  const wire = news.slice(1);
  const showBand = news.some((a) => a.id === LEAD_ID);
  const top = useRef<HTMLElement>(null);

  return (
    <main className="page jr" ref={top}>
      <div className="wrap">
        <header className="jr-mast">
          <div className="jr-mast__bar">
            <span>Made by Marq · Journal &amp; Dispatch</span>
            <span>Issue 01 · December 2026</span>
          </div>
          <div className="jr-mast__title">
            <h1>The Dispatch</h1>
            <p>Notes on web design, local search, and automation for businesses that want to grow.</p>
          </div>
          <div className="jr-rail">
            <nav className="jr-tabs" aria-label="Sections">
              {TABS.map(([f, label]) => (
                <button key={f} type="button" className="jr-tab" aria-current={filter === f ? 'true' : undefined} onClick={() => setFilter(f)}>
                  {label}
                </button>
              ))}
            </nav>
            <button type="button" className="jr-jump" onClick={jumpToSubscribe}>
              Subscribe <span aria-hidden="true">↓</span>
            </button>
          </div>
        </header>

        {lead && (
          <section className={'jr-front' + (wire.length ? '' : ' jr-front--solo')} aria-label="Front page">
            <article className="jr-lead">
              {LEARN_IMAGES[lead.id] && (
                <a className="jr-lead__photo" href={href(lead)} tabIndex={-1} aria-hidden="true">
                  <Photo id={lead.id} eager ratio="16-9" />
                </a>
              )}
              <p className="jr-kicker">
                <span className="jr-kicker__rule" aria-hidden="true" />
                In the news · {TOPIC_LABEL[lead.topic]}
              </p>
              <h2>
                <a href={href(lead)}>{lead.title}</a>
              </h2>
              <p className="jr-deck">{lead.deck}</p>
              <p className="jr-byline">
                By <strong>{AUTHOR}</strong> · {lead.date} · {lead.minutes} min read
              </p>
              <p className="jr-lead__text">{lead.lede[0]}</p>
              <a className="jr-more" href={href(lead)}>
                Continue reading <span aria-hidden="true">→</span>
              </a>
            </article>

            {wire.length > 0 && (
              <aside className="jr-wire" aria-labelledby="jr-wire-h">
                <h2 id="jr-wire-h" className="jr-label">The wire · Latest briefs</h2>
                <ol>
                  {wire.map((a, i) => (
                    <li key={a.id}>
                      <span className="jr-wire__num" aria-hidden="true">{String(i + 1).padStart(2, '0')}</span>
                      <div className="jr-wire__body">
                        <Meta a={a} />
                        <h3>
                          <a href={href(a)}>{a.title}</a>
                        </h3>
                        <p>{a.brief}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              </aside>
            )}
          </section>
        )}
      </div>

      {showBand && <Numbers />}

      <div className="wrap">
        {notes.length > 0 && (
          <section className="jr-notes" aria-labelledby="jr-notes-h">
            <h2 id="jr-notes-h" className="jr-label jr-label--rule">Field notes</h2>
            <ul>
              {notes.map((a) => (
                <li key={a.id}>
                  <a className="jr-notes__photo" href={href(a)} tabIndex={-1} aria-hidden="true">
                    <Photo id={a.id} ratio="4-3" />
                  </a>
                  <Meta a={a} />
                  <h3>
                    <a href={href(a)}>{a.title}</a>
                  </h3>
                  <p>{a.deck}</p>
                  <a className="jr-more jr-more--sm" href={href(a)}>
                    Read note <span aria-hidden="true">→</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}

        <Newsletter />
      </div>
    </main>
  );
}

function renderBlock(b: Block, i: number) {
  return Array.isArray(b) ? (
    <ul key={i}>
      {b.map((t, j) => (
        <li key={j}>{t}</li>
      ))}
    </ul>
  ) : (
    <p key={i}>{b}</p>
  );
}

export function LearnArticle({ slug }: { slug: string }) {
  const a = findArticle(slug.replace(/\/+$/, ''));
  if (!a) {
    return (
      <main className="page jr">
        <div className="wrap">
          <div className="jr-art">
            <a className="jr-back" href="#/learn">← Back to Learn</a>
            <h1 className="jr-art__title">That piece isn’t here.</h1>
            <p className="jr-deck">It may have been retired or the link is off. The latest are on the front page.</p>
          </div>
        </div>
      </main>
    );
  }
  const idx = ARTICLES.indexOf(a);
  const next = ARTICLES[(idx + 1) % ARTICLES.length];
  const img = LEARN_IMAGES[a.id];
  return (
    <main className="page jr">
      <div className="wrap">
        <article className="jr-art">
          <a className="jr-back" href="#/learn">← Back to Learn</a>
          <p className="jr-kicker">
            <span className="jr-kicker__rule" aria-hidden="true" />
            {a.kind === 'news' ? 'In the news' : 'Field note'} · {TOPIC_LABEL[a.topic]}
          </p>
          <h1 className="jr-art__title">{a.title}</h1>
          <p className="jr-deck jr-deck--art">{a.deck}</p>
          <p className="jr-byline jr-byline--art">
            By <strong>{AUTHOR}</strong> · {a.date} · {a.minutes} min read
          </p>

          {img && (
            <figure className="jr-hero">
              <Photo id={a.id} eager ratio={a.id === LEAD_ID ? '16-9' : '4-3'} />
            </figure>
          )}

          <div className="jr-prose">
            {a.lede.map((t, i) => (
              <p key={'l' + i}>{t}</p>
            ))}
            {a.sections.map((s, i) => (
              <section key={i}>
                {s.h && <h2>{s.h}</h2>}
                {s.blocks.map(renderBlock)}
              </section>
            ))}
            {a.take && (
              <blockquote className="jr-take">
                <p className="jr-take__label">The Made by Marq take</p>
                <p>{a.take}</p>
              </blockquote>
            )}
          </div>

          <footer className="jr-art__foot">
            {a.sourceUrl && (
              <p className="jr-source">
                <span className="jr-label">Source</span>
                {a.source}, “{a.sourceTitle}”, {a.date}.{' '}
                <a href={a.sourceUrl} target="_blank" rel="noopener noreferrer">
                  Read the original<span className="jr-sr"> (opens in a new tab)</span> ↗
                </a>
              </p>
            )}
            <p className="jr-quiet">
              {a.cta.line} <a href={a.cta.href}>{a.cta.label} →</a>
            </p>
            <div className="jr-next">
              <span className="jr-label">Next in the Dispatch</span>
              <a href={href(next)}>{next.title}</a>
            </div>
          </footer>
        </article>
      </div>
    </main>
  );
}
