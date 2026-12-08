import type { Offer } from '../offers';

// The three offer icons as drawn in the approved homepage mockup: thin
// charcoal line art with one gold accent each. Coordinates are the mockup's
// own pixels (1024 px wide artboard), so the icons keep its proportions at
// every size. A cream halo behind each gold accent makes the break in the
// window frame that the mockup shows where the accent crosses it.

const INK = 'currentColor';
const GOLD = 'var(--ref-gold, #FCB73B)';
const HALO = 'var(--ref-cream, #FEF3E1)';
const line = { fill: 'none', stroke: INK, strokeWidth: 3, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

const SPARKLE = 'M218 1097 C220 1111 224 1116.5 239 1118.5 C224 1120.5 220 1126 218 1140 C216 1126 212 1120.5 197 1118.5 C212 1116.5 216 1111 218 1097 Z';

function Revamp() {
  return (
    <svg viewBox="126 1060 116 84" width="116" height="84" aria-hidden="true" focusable="false">
      <path {...line} d="M137.5 1065.5 H218.5 A6 6 0 0 1 224.5 1071.5 V1131.5 H137.5 A6 6 0 0 1 131.5 1125.5 V1071.5 A6 6 0 0 1 137.5 1065.5 Z M131.5 1082 H224.5" />
      <circle cx="139.5" cy="1073.5" r="2.4" fill={INK} />
      <circle cx="148" cy="1073.5" r="2.4" fill={INK} />
      <circle cx="156.5" cy="1073.5" r="2.4" fill={INK} />
      <path d={SPARKLE} fill={HALO} stroke={HALO} strokeWidth="9" strokeLinejoin="round" />
      <path d={SPARKLE} fill={GOLD} />
    </svg>
  );
}

function BuildScale() {
  return (
    <svg viewBox="456 1060 108 78" width="108" height="78" aria-hidden="true" focusable="false">
      <path {...line} d="M478 1131.5 H467.5 A6 6 0 0 1 461.5 1125.5 V1071.5 A6 6 0 0 1 467.5 1065.5 H551.5 A6 6 0 0 1 557.5 1071.5 V1125.5 A6 6 0 0 1 551.5 1131.5 H511.5 M461.5 1082 H557.5" />
      <circle cx="469.5" cy="1073.5" r="2.4" fill={INK} />
      <circle cx="478" cy="1073.5" r="2.4" fill={INK} />
      <circle cx="486.5" cy="1073.5" r="2.4" fill={INK} />
      <path
        d="M483.5 1121.5 L503 1107.5 L515.5 1114.5 L538.5 1094 M527 1093 H539.5 V1105"
        fill="none"
        stroke={GOLD}
        strokeWidth="4.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function FullScale() {
  return (
    <svg viewBox="784 1052 120 86" width="120" height="86" aria-hidden="true" focusable="false">
      <rect x="830" y="1058" width="28" height="25" rx="4.5" fill={GOLD} stroke={INK} strokeWidth="3" />
      <path {...line} d="M844 1083 V1108.5 M802.5 1108.5 V1100 A6 6 0 0 1 808.5 1094 H879.5 A6 6 0 0 1 885.5 1100 V1108.5" />
      <rect {...line} x="789.5" y="1108.5" width="26" height="23" rx="5" />
      <rect {...line} x="831" y="1108.5" width="26" height="23" rx="5" />
      <rect {...line} x="872.5" y="1108.5" width="26" height="23" rx="5" />
    </svg>
  );
}

const ICONS: Record<Offer['id'], () => React.JSX.Element> = {
  revamp: Revamp,
  'build-scale': BuildScale,
  'full-scale': FullScale,
};

export function OfferIcon({ id }: { id: Offer['id'] }) {
  const Icon = ICONS[id];
  return <Icon />;
}
