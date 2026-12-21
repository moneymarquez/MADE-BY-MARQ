import { useEffect, useState } from 'react';

// Theme switching contract (issue #105, DESIGN-IOS26 §1).
// Auto (the default) follows prefers-color-scheme: Light is Direction A and
// Dark is Direction B. A Light or Dark override sets <html data-theme> and is
// saved in localStorage under `mbm-theme`; /theme-boot.js applies it before
// first paint. The two theme-color tags follow the resolved theme.

export type ThemePref = 'auto' | 'light' | 'dark';
export const THEME_KEY = 'mbm-theme';
const COLORS = { light: '#E6EEF9', dark: '#06070A' } as const;
const DARK_MQ = '(prefers-color-scheme: dark)';

const readPref = (): ThemePref => {
  try { const v = window.localStorage.getItem(THEME_KEY); return v === 'light' || v === 'dark' ? v : 'auto'; } catch { return 'auto'; }
};

/** Point the theme-color tags at the forced theme, or back at their media-specific values for Auto. */
function syncChrome(pref: ThemePref) {
  const tags = Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'));
  for (const m of tags) {
    const media = m.getAttribute('media') ?? '';
    const auto = media.includes('dark') ? COLORS.dark : COLORS.light;
    m.setAttribute('content', pref === 'auto' ? auto : COLORS[pref]);
  }
}

export function applyTheme(pref: ThemePref) {
  const root = document.documentElement;
  if (pref === 'auto') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', pref);
  syncChrome(pref);
}

export function resolvedTheme(pref: ThemePref): 'light' | 'dark' {
  if (pref !== 'auto') return pref;
  return window.matchMedia?.(DARK_MQ).matches ? 'dark' : 'light';
}

/** The saved preference, the theme it resolves to right now, and a setter that applies immediately. */
export function useTheme(): { pref: ThemePref; resolved: 'light' | 'dark'; setPref: (p: ThemePref) => void } {
  const [pref, setPrefState] = useState<ThemePref>(readPref);
  const [resolved, setResolved] = useState<'light' | 'dark'>(() => resolvedTheme(readPref()));
  useEffect(() => {
    const mq = window.matchMedia?.(DARK_MQ);
    const onOs = () => { const p = readPref(); applyTheme(p); setResolved(resolvedTheme(p)); };
    const onStore = (e: StorageEvent) => { if (e.key === THEME_KEY) { const p = readPref(); setPrefState(p); applyTheme(p); setResolved(resolvedTheme(p)); } };
    const onLocal = () => { const p = readPref(); setPrefState(p); setResolved(resolvedTheme(p)); };
    mq?.addEventListener('change', onOs);
    window.addEventListener('storage', onStore);
    window.addEventListener('mbm:theme', onLocal);
    return () => { mq?.removeEventListener('change', onOs); window.removeEventListener('storage', onStore); window.removeEventListener('mbm:theme', onLocal); };
  }, []);
  const setPref = (p: ThemePref) => {
    try { window.localStorage.setItem(THEME_KEY, p); } catch { /* private mode: this page only */ }
    applyTheme(p);
    setPrefState(p);
    setResolved(resolvedTheme(p));
    window.dispatchEvent(new Event('mbm:theme'));
  };
  return { pref, resolved, setPref };
}

/** Three-way Auto / Light / Dark control, styled like the filter pills. */
export const THEME_OPTIONS: Array<[ThemePref, string]> = [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']];
