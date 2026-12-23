// Icons from the approved mockups (docs/design/mockups/*.html, the `I`
// table in each file's icon script), copied path for path. Decorative: every
// use sits next to a text label, so they are hidden from assistive tech.

export type IosIconName =
  | 'phone' | 'x' | 'check' | 'cal' | 'tap' | 'clock' | 'share' | 'pin'
  | 'globe' | 'mobile' | 'lock' | 'star' | 'chevL' | 'chevR' | 'ext' | 'copy' | 'undo';

const STROKE: Record<Exclude<IosIconName, 'phone' | 'star'>, { d: string; w: number }> = {
  x: { d: '<path d="M7 7l10 10M17 7L7 17"/>', w: 2.2 },
  check: { d: '<path d="M5 12.5l4.5 4.5L19 7.5"/>', w: 2.4 },
  cal: { d: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M9.5 13.5l5 4M14.5 13.5l-5 4"/>', w: 2 },
  tap: { d: '<rect x="7" y="2.8" width="10" height="18.4" rx="2.4"/><path d="M10.5 18.2h3"/>', w: 2 },
  clock: { d: '<circle cx="12" cy="12" r="8.8"/><path d="M12 7.2V12l3.2 2"/>', w: 2 },
  share: { d: '<circle cx="18" cy="5.5" r="2.6"/><circle cx="6" cy="12" r="2.6"/><circle cx="18" cy="18.5" r="2.6"/><path d="M8.3 10.7l7.4-3.9M8.3 13.3l7.4 3.9"/>', w: 2 },
  pin: { d: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>', w: 2 },
  globe: { d: '<circle cx="12" cy="12" r="8.8"/><path d="M3.2 12h17.6M12 3.2c2.6 2.6 3.8 5.6 3.8 8.8s-1.2 6.2-3.8 8.8c-2.6-2.6-3.8-5.6-3.8-8.8S9.4 5.8 12 3.2z"/>', w: 2 },
  mobile: { d: '<rect x="7" y="2.8" width="10" height="18.4" rx="2.4"/><path d="M10.5 18.2h3"/>', w: 2 },
  lock: { d: '<rect x="5" y="10.5" width="14" height="10" rx="2.4"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>', w: 2 },
  chevL: { d: '<path d="M15 5l-7 7 7 7"/>', w: 2.4 },
  chevR: { d: '<path d="M9 6l6 6-6 6"/>', w: 2.2 },
  ext: { d: '<path d="M8 16L16 8M9.5 8H16v6.5"/>', w: 2.2 },
  copy: { d: '<rect x="8.5" y="8.5" width="11" height="12" rx="2.2"/><path d="M15.5 8.5V5.7a2.2 2.2 0 0 0-2.2-2.2H6.7a2.2 2.2 0 0 0-2.2 2.2v9.6a2.2 2.2 0 0 0 2.2 2.2h1.8"/>', w: 2 },
  undo: { d: '<path d="M4 9h10a5 5 0 0 1 0 10H8"/><path d="M8 5L4 9l4 4"/>', w: 2 },
};

const FILLED: Record<'phone' | 'star', string> = {
  phone: '<path d="M6.6 3.2c.5-.2 1.1 0 1.4.5l1.7 2.9c.3.5.2 1.1-.2 1.5l-1.1 1c-.3.3-.4.7-.2 1.1.9 1.8 2.3 3.2 4.1 4.1.4.2.8.1 1.1-.2l1-1.1c.4-.4 1-.5 1.5-.2l2.9 1.7c.5.3.7.9.5 1.4l-.7 1.9c-.3.8-1.1 1.3-1.9 1.2C10.3 18.3 5.7 13.7 4.2 7.3 4 6.5 4.5 5.7 5.3 5.4l1.3-.5z" transform="translate(-.3 -.3) scale(1.03)"/>',
  star: '<path d="M12 2.8l2.8 5.8 6.3.9-4.6 4.4 1.1 6.3L12 17.2l-5.6 3 1.1-6.3L2.9 9.5l6.3-.9z"/>',
};

export function IosIcon({ name }: { name: IosIconName }) {
  if (name === 'phone' || name === 'star') {
    return <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false" dangerouslySetInnerHTML={{ __html: FILLED[name] }} />;
  }
  const s = STROKE[name];
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={s.w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" dangerouslySetInnerHTML={{ __html: s.d }} />;
}
