import type { ReactElement } from 'react';
// Outlined icons for the Outreach screens, drawn on the same 24pt grid and
// 1.6 stroke as the home icons. Decorative: each sits next to a text label.

export type OIconName =
  | 'search' | 'phone' | 'clock' | 'bars' | 'folder' | 'building' | 'megaphone' | 'globe' | 'users' | 'handshake' | 'share'
  | 'chevron' | 'flame' | 'trend' | 'copy' | 'map' | 'layers' | 'check' | 'back' | 'star' | 'alert';

const P: Record<OIconName, ReactElement> = {
  search: <><circle cx="10.5" cy="10.5" r="6" /><path d="M15 15l5.5 5.5" /></>,
  phone: <><path d="M6.6 3.8 9 3.5l1.6 4-2 1.4a11 11 0 0 0 6.5 6.5l1.4-2 4 1.6-.3 2.4a2.2 2.2 0 0 1-2.4 1.9C10.9 18.9 5.1 13.1 4.7 6.2a2.2 2.2 0 0 1 1.9-2.4z" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  bars: <><path d="M5 20v-5M10 20V9M15 20v-8M20 20V5" /></>,
  folder: <><path d="M3.5 6.5a1 1 0 0 1 1-1h5l2 2.5h8a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1z" /></>,
  building: <><path d="M4 20.5h16M6 20.5V5.5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v15M14 9.5h3a1 1 0 0 1 1 1v10" /><path d="M9 8h2M9 11.5h2M9 15h2" /></>,
  megaphone: <><path d="M4 10v4a1 1 0 0 0 1 1h2l8 4.5v-15L7 9H5a1 1 0 0 0-1 1z" /><path d="M7 15l1.2 4.5h2.3L9.6 15M18.5 9.5a3.5 3.5 0 0 1 0 5" /></>,
  globe: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.5 3.5 5.3 3.5 8.5s-1.1 6-3.5 8.5c-2.4-2.5-3.5-5.3-3.5-8.5s1.1-6 3.5-8.5z" /></>,
  users: <><circle cx="9" cy="8.5" r="3.3" /><path d="M3 19c.8-3.3 3.1-5 6-5s5.2 1.7 6 5" /><path d="M15.5 5.6a3.1 3.1 0 0 1 0 5.9M17.6 14.4c1.8.6 3 2.2 3.4 4.6" /></>,
  handshake: <><path d="M2.5 9.5l4-3 4 1.5M21.5 9.5l-4-3-5.5 2-3 2.5a1.4 1.4 0 0 0 2 2l2.5-1.5 5 4.5" /><path d="M2.5 9.5v5l5.5 5 2-1.5M21.5 9.5v5l-3 2.5M8 15l2 2M10.5 13.5l2.5 2.5" /></>,
  share: <><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="6" r="2.5" /><circle cx="18" cy="18" r="2.5" /><path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6" /></>,
  chevron: <><path d="M9.5 5.5L16 12l-6.5 6.5" /></>,
  back: <><path d="M14.5 5.5L8 12l6.5 6.5" /></>,
  flame: <><path d="M12 21c3.6 0 6-2.4 6-5.8 0-3.7-3-5.7-4-9.2-1.8 1.4-2.6 3.3-2.6 5-1.2-.6-2-1.8-2.2-3.2C7.6 9.5 6 11.8 6 15.2 6 18.6 8.4 21 12 21z" /></>,
  trend: <><path d="M3 17.5l6-6 4 4 7.5-8" /><path d="M15.5 7.5h5v5" /></>,
  copy: <><rect x="8.5" y="8.5" width="11" height="12" rx="1.6" /><path d="M15.5 8.5V5a1 1 0 0 0-1-1h-9a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h3" /></>,
  map: <><path d="M3.5 6.5l5.5-2 6 2 5.5-2v13l-5.5 2-6-2-5.5 2z" /><path d="M9 4.5v13M15 6.5v13" /></>,
  layers: <><path d="M12 4l8.5 4.5L12 13 3.5 8.5z" /><path d="M3.5 12.5L12 17l8.5-4.5M3.5 16.2L12 20.7l8.5-4.5" /></>,
  check: <><path d="M5 12.5l4.5 4.5L19 7.5" /></>,
  star: <><path d="M12 3.8l2.5 5.2 5.6.7-4.1 3.9 1 5.6L12 16.5l-5 2.7 1-5.6-4.1-3.9 5.6-.7z" /></>,
  alert: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5v5.5M12 16.3v.2" /></>,
};

export function OIcon({ name, size = 22, className }: { name: OIconName; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{P[name]}</svg>
  );
}
