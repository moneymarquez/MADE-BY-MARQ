import { Header, Footer } from './components/Chrome';
import { useHashRoute, useTheme } from './hooks';
import Home from './pages/Home';
import HowItWorks from './pages/HowItWorks';
import About from './pages/About';
import Contact from './pages/Contact';
import Audit from './pages/Audit';
import Results from './pages/Results';

export default function App() {
  const route = useHashRoute();
  const [theme, toggleTheme] = useTheme();

  const page = () => {
    switch (route) {
      case '/how-it-works':
        return <HowItWorks />;
      case '/about':
        return <About />;
      case '/contact':
        return <Contact />;
      case '/audit':
        return <Audit />;
      case '/results':
        return <Results />;
      default:
        return <Home />;
    }
  };

  return (
    // container-type is what makes the design's `cqw` type scale resolve
    // against the app's own width instead of the viewport — every clamp()
    // in the pages depends on this wrapper existing.
    <div
      className={theme === 'light' ? 'mbm-light' : ''}
      style={{
        containerType: 'inline-size',
        minHeight: '100vh',
        background: 'var(--color-bg)',
        color: 'var(--color-text)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <Header route={route} />
      <div style={{ flex: 1 }}>{page()}</div>
      <Footer theme={theme} onToggleTheme={toggleTheme} />
    </div>
  );
}
