import { useEffect, useState } from 'react';

/** Hash routing: `#/`, `#/work`, `#/services`, `#/how-it-works`, `#/about`,
 *  `#/contact`, `#/audit`, `#/results`. Unknown routes fall back to Home.
 *
 *  Hash rather than History API on purpose: the site is served by a
 *  Cloudflare Worker's static-asset binding, and hash routes need no
 *  server-side rewrite rules to survive a deep link or a refresh. */
export function useHashRoute(): string {
  const [route, setRoute] = useState(() => normalize(window.location.hash));

  useEffect(() => {
    const onChange = () => {
      setRoute(normalize(window.location.hash));
      window.scrollTo(0, 0);
      // Move focus to the new page's content so keyboard and screen-reader
      // users land on it rather than on the link they just activated.
      document.getElementById('main')?.focus({ preventScroll: true });
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);

  return route;
}

function normalize(hash: string): string {
  const h = (hash || '#/').replace(/^#/, '');
  return h || '/';
}

export function navigate(path: string): void {
  window.location.hash = `#${path}`;
}

export type Theme = 'dark' | 'light';

/** Cream is the first-visit experience.
 *
 *  The approved direction is warm cream, gold and charcoal, so a first-time
 *  visitor sees cream whatever their OS prefers. Charcoal stays available:
 *  an explicit choice (the footer toggle, persisted) or `?theme=dark`
 *  overrides the default. Stored values from the earlier site ('dark' /
 *  'light') keep working, so a returning visitor keeps their choice. */
export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const fromQuery = new URLSearchParams(window.location.search).get('theme');
      if (fromQuery === 'light' || fromQuery === 'dark') return fromQuery;
      const stored = localStorage.getItem('mbm-theme');
      if (stored === 'light' || stored === 'dark') return stored;
    } catch {
      // Private-mode localStorage throws on access; fall through.
    }
    return 'light';
  });

  useEffect(() => {
    // Painted on <body> as well as the app wrapper so the area beyond the
    // app's own height (overscroll, short pages) matches the theme.
    document.body.classList.toggle('mbm-dark', theme === 'dark');
    document.documentElement.style.colorScheme = theme;
  }, [theme]);

  const toggle = () => {
    setTheme((t) => {
      const next = t === 'light' ? 'dark' : 'light';
      try {
        localStorage.setItem('mbm-theme', next);
      } catch {
        // Non-fatal — the toggle still works for this session.
      }
      return next;
    });
  };

  return [theme, toggle];
}
