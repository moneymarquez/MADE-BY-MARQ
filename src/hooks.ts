import { useEffect, useState } from 'react';

/** Hash routing, matching the design's `#/`, `#/how-it-works`, `#/about`,
 *  `#/contact`, `#/audit`, `#/results`.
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

/** Dark is the brand's default, not the OS's choice.
 *
 *  The spec defines dark in :root and light as an opt-in `.mbm-light`
 *  override, and the near-black palette is the identity — a first-time
 *  visitor on a light-mode laptop should still see the site as designed.
 *  So the OS preference is deliberately NOT consulted; only an explicit
 *  choice (the footer toggle, persisted) or `?theme=` overrides dark. */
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
    return 'dark';
  });

  useEffect(() => {
    // Painted on <body> as well as the app wrapper so the area beyond the
    // app's own height (overscroll, short pages) matches the theme.
    document.body.classList.toggle('mbm-light', theme === 'light');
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
