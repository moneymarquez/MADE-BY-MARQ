import type { ReactElement } from 'react';
// Outlined icons for the approved home design: 24pt grid, 1.6 stroke, round
// caps. Decorative (aria-hidden): every use sits next to a text label.

export type HomeIconName =
  | 'menu' | 'bot' | 'user' | 'users' | 'userPlus' | 'phone' | 'trend' | 'document' | 'layers' | 'calendar' | 'chevron'
  | 'sparkle' | 'headset' | 'gear' | 'bars' | 'checkCircle' | 'alert' | 'close' | 'check' | 'home';

const P: Record<HomeIconName, ReactElement> = {
  menu: <><path d="M3.5 6.5h17M3.5 12h17M3.5 17.5h17" /></>,
  bot: <><rect x="4.5" y="8" width="15" height="11" rx="4" /><path d="M12 8V5" /><circle cx="12" cy="4" r="1" /><circle cx="9.3" cy="13.3" r=".9" fill="currentColor" /><circle cx="14.7" cy="13.3" r=".9" fill="currentColor" /><path d="M2.5 12.5v2M21.5 12.5v2" /></>,
  user: <><circle cx="12" cy="9" r="3.6" /><path d="M5.2 19.2c1.3-3 3.8-4.4 6.8-4.4s5.5 1.4 6.8 4.4" /></>,
  users: <><circle cx="9" cy="8.5" r="3.3" /><path d="M3 19c.8-3.3 3.1-5 6-5s5.2 1.7 6 5" /><path d="M15.5 5.6a3.1 3.1 0 0 1 0 5.9M17.6 14.4c1.8.6 3 2.2 3.4 4.6" /></>,
  userPlus: <><circle cx="10" cy="8.5" r="3.3" /><path d="M3.5 19c.8-3.3 3.3-5 6.5-5 1.6 0 3 .4 4.1 1.2" /><path d="M18.5 13v6M15.5 16h6" /></>,
  phone: <><path d="M6.6 3.8 9 3.5l1.6 4-2 1.4a11 11 0 0 0 6.5 6.5l1.4-2 4 1.6-.3 2.4a2.2 2.2 0 0 1-2.4 1.9C10.9 18.9 5.1 13.1 4.7 6.2a2.2 2.2 0 0 1 1.9-2.4z" /></>,
  trend: <><path d="M3 17.5l6-6 4 4 7.5-8" /><path d="M15.5 7.5h5v5" /></>,
  document: <><path d="M6.5 3h7.5l4.5 4.5V20a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" /><path d="M14 3v4.5h4.5M8.5 12.5h7M8.5 16h7" /></>,
  layers: <><path d="M12 4l8.5 4.5L12 13 3.5 8.5z" /><path d="M3.5 12.5L12 17l8.5-4.5M3.5 16.2L12 20.7l8.5-4.5" /></>,
  calendar: <><rect x="3.5" y="5" width="17" height="15.5" rx="2" /><path d="M3.5 9.5h17M8 3v4M16 3v4" /></>,
  chevron: <><path d="M9.5 5.5L16 12l-6.5 6.5" /></>,
  sparkle: <><path d="M12 3c.6 4.6 2.4 6.4 7 7-4.6.6-6.4 2.4-7 7-.6-4.6-2.4-6.4-7-7 4.6-.6 6.4-2.4 7-7z" /><path d="M19 15.5c.2 1.6.9 2.3 2.5 2.5-1.6.2-2.3.9-2.5 2.5-.2-1.6-.9-2.3-2.5-2.5 1.6-.2 2.3-.9 2.5-2.5z" /></>,
  headset: <><path d="M4.5 14v-2a7.5 7.5 0 0 1 15 0v2" /><rect x="3" y="13.5" width="4" height="6" rx="1.6" /><rect x="17" y="13.5" width="4" height="6" rx="1.6" /><path d="M19 19.5c0 1.4-2.2 2-5 2" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M12 2.8l1.6 2.4 2.8-.7.7 2.8 2.4 1.6-1.2 2.6 1.2 2.6-2.4 1.6-.7 2.8-2.8-.7L12 21.2l-1.6-2.4-2.8.7-.7-2.8-2.4-1.6 1.2-2.6-1.2-2.6 2.4-1.6.7-2.8 2.8.7z" /></>,
  bars: <><path d="M5 20v-5M10 20V9M15 20v-8M20 20V5" /></>,
  checkCircle: <><circle cx="12" cy="12" r="8.5" /><path d="M8.2 12.3l2.6 2.6 5-5.2" /></>,
  alert: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5v5.5M12 16.3v.2" /></>,
  close: <><path d="M6 6l12 12M18 6L6 18" /></>,
  check: <><path d="M5 12.5l4.5 4.5L19 7.5" /></>,
  home: <><path d="M4 10.5L12 4l8 6.5V20h-5.5v-5.5h-5V20H4z" /></>,
};

export function HIcon({ name, size = 24, stroke = 1.6, className }: { name: HomeIconName; size?: number; stroke?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{P[name]}</svg>
  );
}
