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

/** The site has one theme: the approved cream, gold and charcoal design.
 *
 *  An earlier version defaulted to an all-charcoal theme and remembered a
 *  visitor's choice in localStorage ('mbm-theme'). That stored value made
 *  returning visitors see a black hero instead of the approved cream one, so
 *  the theme switch is retired: the key is cleared and nothing reads it. */
export function useRetireLegacyTheme(): void {
  useEffect(() => {
    try {
      localStorage.removeItem('mbm-theme');
    } catch {
      // Private-mode localStorage throws on access; nothing to clear.
    }
    document.body.classList.remove('mbm-dark', 'mbm-light');
    document.documentElement.style.colorScheme = 'light';
  }, []);
}
