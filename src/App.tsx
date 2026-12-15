import { lazy, Suspense, useEffect } from 'react';
import { Header, Footer } from './components/Chrome';
import { useHashRoute, useRetireLegacyTheme } from './hooks';
import { applyMeta } from './applyMeta';
import Home from './pages/Home';
import Work from './pages/Work';
import Services from './pages/Services';
import HowItWorks from './pages/HowItWorks';
import About from './pages/About';
import Contact from './pages/Contact';
import Audit from './pages/Audit';
import Results from './pages/Results';
import PartnerLogin from './pages/PartnerLogin';
import Quiz from './pages/Quiz';
import Launch from './pages/Launch';
import Learn, { LearnArticle } from './pages/Learn';

// Lazy so Stripe.js and the payment page stay out of the marketing bundle.
const Pay = lazy(() => import('./pages/Pay'));

/** Unknown routes fall back to Home, as before. */
const ROUTES: Record<string, () => React.JSX.Element | null> = {
  '/': Home,
  '/work': Work,
  '/services': Services,
  '/how-it-works': HowItWorks,
  '/about': About,
  '/contact': Contact,
  '/audit': Audit,
  '/quiz': Quiz,
  '/launch': Launch,
  '/learn': Learn,
  '/results': Results,
  '/partner-login': PartnerLogin,
};

export default function App() {
  const route = useHashRoute();
  useRetireLegacyTheme();

  useEffect(() => applyMeta(route), [route]);

  const isPay = route === '/pay' || route.startsWith('/pay/');
  // Articles live at #/learn/<slug>; Learn stays current in the nav.
  const learnSlug = route.startsWith('/learn/') ? safeDecode(route.slice('/learn/'.length)) : null;
  const Page = ROUTES[route] ?? Home;
  const isHome = !isPay && learnSlug === null && Page === Home;

  return (
    // container-type keeps the audit and results pages' `cqw` type scale
    // resolving against the app's own width.
    <div
      style={{
        containerType: 'inline-size',
        minHeight: '100vh',
        background: 'var(--color-bg)',
        color: 'var(--color-text)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <a className="skip-link" href="#main" onClick={skipToMain}>
        Skip to content
      </a>
      {/* Home renders its own header inside the hero, as the approved
          reference draws it. Every other page gets it here. */}
      {!isHome && <Header route={learnSlug !== null ? '/learn' : route} />}
      <div id="main" tabIndex={-1} style={{ flex: 1, outline: 'none' }}>
        {isPay ? (
          <Suspense fallback={<main className="page" />}>
            {/* Keyed by link so opening a different payment link in the same tab
                starts fresh instead of reusing the previous link's state. */}
            <Pay key={route} route={route} />
          </Suspense>
        ) : learnSlug !== null ? (
          <LearnArticle slug={learnSlug} />
        ) : (
          <Page />
        )}
      </div>
      <Footer variant={isHome ? 'home' : 'full'} />
    </div>
  );
}

/** `#main` would be read as a hash route, so the skip link moves focus
 *  itself instead of changing the URL. */
function skipToMain(e: React.MouseEvent) {
  e.preventDefault();
  document.getElementById('main')?.focus();
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
