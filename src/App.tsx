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
  '/results': Results,
  '/partner-login': PartnerLogin,
};

export default function App() {
  const route = useHashRoute();
  useRetireLegacyTheme();

  useEffect(() => applyMeta(route), [route]);

  const isPay = route === '/pay' || route.startsWith('/pay/');
  const Page = ROUTES[route] ?? Home;
  const isHome = !isPay && Page === Home;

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
      {!isHome && <Header route={route} />}
      <div id="main" tabIndex={-1} style={{ flex: 1, outline: 'none' }}>
        {isPay ? (
          <Suspense fallback={<main className="page" />}>
            {/* Keyed by link so opening a different payment link in the same tab
                starts fresh instead of reusing the previous link's state. */}
            <Pay key={route} route={route} />
          </Suspense>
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
