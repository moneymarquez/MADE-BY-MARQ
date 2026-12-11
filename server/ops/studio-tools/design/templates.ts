import { PRESETS, SCHEMA, type DesignDoc, type Element, type Frame, type Kind, type Layer, type LayeredDoc, type PresetKey, type Section, type WebsiteDoc } from './model';
import { inkOn } from './render';

// Deterministic mockup templates (master brief §6 "Business plan &
// mockups"; MB-6.10). Content comes ONLY from the client's own onboarding
// answers and uploads (business name, kind of business, location, hours,
// what makes them different, why customers pick them, services from the
// plan, brand colors, logo and photos). Nothing is invented: a section
// whose input is missing is left out and listed under provenance.missing.
// Every generated document is marked as a draft. No model is called.

export interface Inputs {
  businessName: string;
  bizType: string | null;
  location: string | null;
  hours: string | null;
  different: string | null;
  whyPick: string | null;
  services: string[];
  palette: string[];          // #RRGGBB, as the client chose them ([] = not chosen)
  logo: string | null;        // asset id (image upload)
  photos: string[];           // asset ids (image uploads)
  submissionId: string | null;
  used: string[];
  missing: string[];
}

export const TEMPLATES: Record<Kind, Array<{ key: string; label: string; needsAnswers: boolean }>> = {
  website: [
    { key: 'classic', label: 'Classic: centered hero, story, services, visit, contact', needsAnswers: true },
    { key: 'split', label: 'Split: photo beside the headline, services grid', needsAnswers: true },
    { key: 'bold', label: 'Bold: brand-color hero band and large type', needsAnswers: true },
    { key: 'blank', label: 'Blank page', needsAnswers: false },
  ],
  logo: [
    { key: 'wordmark', label: 'Wordmark and brand board', needsAnswers: false },
    { key: 'monogram', label: 'Monogram in a circle and brand board', needsAnswers: false },
    { key: 'badge', label: 'Badge with name and kind of business', needsAnswers: true },
  ],
  social: [
    { key: 'grid-clean', label: 'Profile grid: light posts', needsAnswers: true },
    { key: 'grid-bold', label: 'Profile grid: brand-color posts', needsAnswers: true },
    { key: 'blank', label: 'One blank feed post', needsAnswers: false },
  ],
  ad: [
    { key: 'offer', label: 'Why choose us: feed, story and link sizes', needsAnswers: true },
    { key: 'local', label: 'Visit us (location and hours): feed, story and link sizes', needsAnswers: true },
    { key: 'blank', label: 'One blank feed ad', needsAnswers: false },
  ],
};

/** Neutral colors used when the client has not chosen any (listed in provenance). */
export const NEUTRAL = ['#1F2937', '#F3F4F6', '#B45309'];

/** First sentence of the client's own words, cut at a word boundary. */
export function firstSentence(s: string | null, max = 160): string | null {
  if (!s) return null;
  const t = s.replace(/\s+/g, ' ').trim();
  if (!t) return null;
  const m = /^(.+?[.!?])(\s|$)/.exec(t);
  const one = m ? m[1]! : t;
  if (one.length <= max) return one;
  const cut = one.slice(0, max - 1);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 40 ? cut.lastIndexOf(' ') : cut.length)}…`;
}

function colors(i: Inputs) {
  const p = i.palette.length ? i.palette : NEUTRAL;
  const primary = p[0]!;
  const secondary = p[1] ?? '#F3F4F6';
  const accent = p[2] ?? primary;
  return { primary, secondary, accent, onPrimary: inkOn(primary), onSecondary: inkOn(secondary) };
}

const provenance = (i: Inputs) => ({ submissionId: i.submissionId, used: i.used.slice(0, 40), missing: i.missing.slice(0, 40) });
const tagline = (i: Inputs) => [i.bizType, i.location ? `in ${i.location}` : null].filter(Boolean).join(' ') || null;
const initials = (name: string) => name.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).slice(0, 2).map((w) => w.replace(/[^A-Za-z0-9]/g, '')[0]?.toUpperCase() ?? '').join('') || name.slice(0, 1).toUpperCase();

// ── Website ─────────────────────────────────────────────────────────────
export function websiteDoc(i: Inputs, template: string, title: string): WebsiteDoc {
  const c = colors(i);
  const sections: Section[] = [];
  const el = <T extends Element>(e: T) => e;
  const nav: Section = { id: 'sec-nav', name: 'Navigation', layout: 'stack', style: { background: template === 'bold' ? c.primary : '#FFFFFF', padY: 16 }, elements: [
    el({ id: 'nav', type: 'nav', brand: i.businessName, style: {}, links: [
      { label: 'About', href: '#about' }, ...(i.services.length ? [{ label: 'Services', href: '#services' }] : []), ...(i.location || i.hours ? [{ label: 'Visit', href: '#visit' }] : []), { label: 'Contact', href: '#contact' },
    ] }),
  ] };
  sections.push(nav);
  if (template === 'blank') {
    sections.push({ id: 'sec-hero', name: 'Hero', layout: 'stack', style: { padY: 64 }, elements: [el({ id: 'hero-title', type: 'headline', level: 1, text: i.businessName, style: {} })] });
  } else {
    const heroEls: Element[] = [el({ id: 'hero-title', type: 'headline', level: 1, text: i.businessName, style: template === 'bold' ? { size: 64, weight: 800 } : {} })];
    const tl = tagline(i);
    if (tl) heroEls.push(el({ id: 'hero-sub', type: 'text', text: tl, style: { size: 20 } }));
    const why = firstSentence(i.whyPick);
    if (why) heroEls.push(el({ id: 'hero-why', type: 'text', text: why, style: { size: 18 } }));
    heroEls.push(el({ id: 'hero-cta', type: 'button', label: 'Get in touch', href: '#contact', style: template === 'bold' ? { background: c.secondary, color: c.onSecondary } : { background: c.primary } }));
    const photo = i.photos[0] ?? null;
    if (template === 'split' && photo) {
      sections.push({ id: 'sec-hero', name: 'Hero', layout: 'split', style: { padY: 64 }, elements: [
        ...heroEls, el({ id: 'hero-photo', type: 'image', src: `asset:${photo}`, alt: `Photo from ${i.businessName}`, style: { radius: 16 } }),
      ] });
    } else {
      sections.push({ id: 'sec-hero', name: 'Hero', layout: 'stack', style: template === 'bold' ? { background: c.primary, color: c.onPrimary, padY: 96 } : { padY: 80, align: 'center' }, elements: heroEls });
      if (photo && template === 'classic') sections.push({ id: 'sec-photo', name: 'Photo', layout: 'stack', style: { padY: 0 }, elements: [el({ id: 'photo-1', type: 'image', src: `asset:${photo}`, alt: `Photo from ${i.businessName}`, style: { radius: 16 } })] });
    }
    if (i.different || i.whyPick) {
      const els: Element[] = [el({ id: 'about-title', type: 'headline', level: 2, text: `Why people choose ${i.businessName}`, style: {} })];
      if (i.different) els.push(el({ id: 'about-different', type: 'text', text: i.different.slice(0, 2000), style: {} }));
      if (i.whyPick && i.whyPick !== i.different) els.push(el({ id: 'about-why', type: 'text', text: i.whyPick.slice(0, 2000), style: {} }));
      sections.push({ id: 'sec-about', name: 'About', layout: 'stack', style: { background: c.secondary, color: c.onSecondary, padY: 64 }, elements: els });
    }
    if (i.services.length) {
      sections.push({ id: 'sec-services', name: 'Services', layout: 'grid', style: { padY: 64 }, elements: [
        el({ id: 'services-title', type: 'headline', level: 2, text: 'Services', style: {} }),
        ...i.services.slice(0, 6).map((s, k) => el({ id: `service-${k + 1}`, type: 'headline', level: 3, text: s.slice(0, 300), style: { padY: 16, padX: 16, radius: 12, background: '#FFFFFF', color: '#111111' } })),
      ] });
    }
    if (i.location || i.hours) {
      sections.push({ id: 'sec-visit', name: 'Visit', layout: 'stack', style: { padY: 56, background: template === 'bold' ? c.accent : '#FFFFFF', color: template === 'bold' ? inkOn(c.accent) : '#111111' }, elements: [
        el({ id: 'visit-title', type: 'headline', level: 2, text: 'Visit us', style: {} }),
        ...(i.location ? [el({ id: 'visit-location', type: 'text', text: i.location.slice(0, 2000), style: {} })] : []),
        ...(i.hours ? [el({ id: 'visit-hours', type: 'text', text: i.hours.slice(0, 2000), style: {} })] : []),
      ] });
    }
  }
  sections.push({ id: 'sec-contact', name: 'Contact', layout: 'stack', style: { padY: 64 }, elements: [
    el({ id: 'contact-title', type: 'headline', level: 2, text: `Contact ${i.businessName}`, style: {} }),
    el({ id: 'contact-form', type: 'form', submit: 'Send', style: {}, fields: [{ label: 'Your name', kind: 'text' }, { label: 'Email or phone', kind: 'text' }, { label: 'How can we help?', kind: 'textarea' }] }),
  ] });
  return { schema: SCHEMA, kind: 'website', title, draft: true, palette: i.palette.length ? i.palette.slice(0, 8) : NEUTRAL, provenance: provenance(i),
    fonts: { heading: template === 'classic' ? 'serif' : 'sans', body: 'sans' }, pages: [{ id: 'page-home', name: 'Home', slug: '', sections }] };
}

// ── Layered (logo, social, ad) ──────────────────────────────────────────
const L = (p: Partial<Layer> & Pick<Layer, 'id' | 'name' | 'type' | 'x' | 'y' | 'w' | 'h'>): Layer => ({
  rotation: 0, opacity: 1, hidden: false, fill: null, stroke: null, strokeWidth: 0, radius: 0, text: '', font: 'sans', size: 48, weight: 600,
  color: '#111111', align: 'left', src: '', alt: '', fit: 'cover', ...p,
});
const frame = (id: string, name: string, preset: PresetKey, background: string, layers: Layer[]): Frame => ({ id, name, preset, width: PRESETS[preset].width, height: PRESETS[preset].height, background, layers });

function brandBoard(i: Inputs): Frame {
  const pal = i.palette.length ? i.palette : NEUTRAL;
  const sw = pal.slice(0, 6).flatMap((hex, k) => [
    L({ id: `swatch-${k + 1}`, name: `Color ${k + 1}`, type: 'rect', x: 80 + k * 240, y: 300, w: 200, h: 200, fill: hex, radius: 16, stroke: '#D6D6DA', strokeWidth: 2 }),
    L({ id: `swatch-${k + 1}-code`, name: `Color ${k + 1} code`, type: 'text', x: 80 + k * 240, y: 520, w: 200, h: 40, text: hex, size: 28, weight: 500, color: '#111111' }),
  ]);
  return frame('frame-brand', 'Brand board', 'brand', '#FFFFFF', [
    L({ id: 'brand-title', name: 'Brand name', type: 'text', x: 80, y: 80, w: 1440, h: 100, text: i.businessName.slice(0, 500), size: 72, weight: 800 }),
    L({ id: 'brand-colors-label', name: 'Colors label', type: 'text', x: 80, y: 220, w: 800, h: 50, text: i.palette.length ? 'Brand colors (chosen by the client)' : 'Colors: not chosen by the client yet (neutral placeholder)', size: 30, weight: 600, color: '#48484D' }),
    ...sw,
    L({ id: 'type-heading', name: 'Heading type', type: 'text', x: 80, y: 640, w: 1440, h: 80, text: 'Heading type · Aa Bb Cc 123', size: 56, weight: 700, font: 'serif' }),
    L({ id: 'type-body', name: 'Body type', type: 'text', x: 80, y: 760, w: 1440, h: 60, text: 'Body type · Aa Bb Cc 123', size: 36, weight: 400 }),
  ]);
}

export function logoDoc(i: Inputs, template: string, title: string): LayeredDoc {
  const c = colors(i);
  const name = i.businessName;
  const frames: Frame[] = [];
  if (template === 'monogram') {
    frames.push(frame('frame-logo', 'Primary logo', 'logo', '#FFFFFF', [
      L({ id: 'mark', name: 'Circle mark', type: 'ellipse', x: 80, y: 100, w: 400, h: 400, fill: c.primary }),
      L({ id: 'mark-initials', name: 'Initials', type: 'text', x: 80, y: 210, w: 400, h: 180, text: initials(name), size: 160, weight: 800, color: c.onPrimary, align: 'center' }),
      L({ id: 'wordmark', name: 'Name', type: 'text', x: 540, y: 230, w: 620, h: 140, text: name, size: 72, weight: 700, color: '#111111' }),
    ]));
  } else if (template === 'badge') {
    frames.push(frame('frame-logo', 'Primary logo', 'logo', '#FFFFFF', [
      L({ id: 'badge', name: 'Badge', type: 'rect', x: 150, y: 90, w: 900, h: 420, fill: c.primary, radius: 210 }),
      L({ id: 'wordmark', name: 'Name', type: 'text', x: 200, y: 190, w: 800, h: 120, text: name, size: 84, weight: 800, color: c.onPrimary, align: 'center' }),
      L({ id: 'badge-sub', name: 'Kind of business', type: 'text', x: 200, y: 340, w: 800, h: 60, text: (i.bizType ?? '').toUpperCase(), size: 36, weight: 600, color: c.onPrimary, align: 'center' }),
    ]));
  } else {
    frames.push(frame('frame-logo', 'Primary logo', 'logo', '#FFFFFF', [
      L({ id: 'wordmark', name: 'Name', type: 'text', x: 100, y: 220, w: 1000, h: 140, text: name, size: 110, weight: 800, color: c.primary, align: 'center', font: 'serif' }),
      L({ id: 'underline', name: 'Underline', type: 'rect', x: 450, y: 400, w: 300, h: 12, fill: c.accent, radius: 6 }),
    ]));
  }
  frames.push(frame('frame-icon', 'Icon mark', 'icon', c.primary, [
    L({ id: 'icon-initials', name: 'Initials', type: 'text', x: 0, y: 150, w: 512, h: 220, text: initials(name), size: 200, weight: 800, color: c.onPrimary, align: 'center' }),
  ]));
  frames.push(brandBoard(i));
  if (i.logo) frames.push(frame('frame-current', 'Client’s current logo (reference)', 'logo', '#FFFFFF', [
    L({ id: 'current-logo', name: 'Uploaded logo', type: 'image', x: 100, y: 50, w: 1000, h: 500, src: `asset:${i.logo}`, alt: `${name} logo as uploaded by the client`, fit: 'contain' }),
  ]));
  return { schema: SCHEMA, kind: 'logo', title, draft: true, palette: i.palette.length ? i.palette.slice(0, 8) : NEUTRAL, provenance: provenance(i), frames };
}

function post(id: string, name: string, bg: string, ink: string, heading: string, body: string | null, logo: string | null): Frame {
  const layers: Layer[] = [
    L({ id: `${id}-heading`, name: 'Heading', type: 'text', x: 90, y: body ? 300 : 420, w: 900, h: 200, text: heading.slice(0, 500), size: 84, weight: 800, color: ink }),
  ];
  if (body) layers.push(L({ id: `${id}-body`, name: 'Text', type: 'text', x: 90, y: 560, w: 900, h: 360, text: body.slice(0, 500), size: 44, weight: 500, color: ink }));
  if (logo) layers.push(L({ id: `${id}-logo`, name: 'Logo', type: 'image', x: 90, y: 90, w: 220, h: 120, src: `asset:${logo}`, alt: 'Logo', fit: 'contain' }));
  return frame(id, name, 'square', bg, layers);
}

export function socialDoc(i: Inputs, template: string, title: string): LayeredDoc {
  const c = colors(i);
  const bold = template === 'grid-bold';
  const bg = (k: number) => (bold ? [c.primary, c.secondary, c.accent][k % 3]! : k % 2 ? c.secondary : '#FFFFFF');
  const frames: Frame[] = [];
  frames.push(frame('frame-profile', 'Profile picture', 'profile', c.primary, i.logo
    ? [L({ id: 'profile-logo', name: 'Logo', type: 'image', x: 40, y: 40, w: 320, h: 320, src: `asset:${i.logo}`, alt: `${i.businessName} logo`, fit: 'contain' })]
    : [L({ id: 'profile-initials', name: 'Initials', type: 'text', x: 0, y: 110, w: 400, h: 180, text: initials(i.businessName), size: 160, weight: 800, color: c.onPrimary, align: 'center' })]));
  if (template === 'blank') {
    frames.push(frame('post-1', 'Feed post', 'square', '#FFFFFF', [L({ id: 'post-1-heading', name: 'Heading', type: 'text', x: 90, y: 420, w: 900, h: 200, text: i.businessName, size: 84, weight: 800 })]));
  } else {
    const posts: Array<[string, string | null]> = [[i.businessName, tagline(i)]];
    if (i.whyPick || i.different) posts.push([`Why people choose ${i.businessName}`, firstSentence(i.whyPick ?? i.different, 220)]);
    if (i.services.length) posts.push(['Services', i.services.slice(0, 5).join('\n')]);
    if (i.location || i.hours) posts.push(['Visit us', [i.location, i.hours].filter(Boolean).join('\n').slice(0, 300)]);
    posts.forEach(([h, b], k) => { const back = bg(k); frames.push(post(`post-${k + 1}`, `Post ${k + 1}`, back, inkOn(back), h.slice(0, 120), b, k === 0 ? i.logo : null)); });
    i.photos.slice(0, 3).forEach((p, k) => frames.push(frame(`photo-post-${k + 1}`, `Photo post ${k + 1}`, 'square', '#FFFFFF', [
      L({ id: `photo-post-${k + 1}-image`, name: 'Photo', type: 'image', x: 0, y: 0, w: 1080, h: 1080, src: `asset:${p}`, alt: `Photo from ${i.businessName}` }),
      L({ id: `photo-post-${k + 1}-tag`, name: 'Name tag', type: 'cta', x: 60, y: 940, w: 560, h: 90, text: i.businessName.slice(0, 40), size: 40, weight: 700, fill: c.primary, radius: 45 }),
    ])));
    frames.push(frame('story-1', 'Story', 'story', c.primary, [
      L({ id: 'story-1-heading', name: 'Heading', type: 'text', x: 90, y: 700, w: 900, h: 300, text: i.businessName, size: 110, weight: 800, color: c.onPrimary, align: 'center' }),
      L({ id: 'story-1-cta', name: 'Call to action', type: 'cta', x: 290, y: 1500, w: 500, h: 120, text: 'Get in touch', size: 48, weight: 700, fill: c.secondary, color: c.onSecondary, radius: 60 }),
    ]));
  }
  return { schema: SCHEMA, kind: 'social', title, draft: true, palette: i.palette.length ? i.palette.slice(0, 8) : NEUTRAL, provenance: provenance(i), frames: frames.slice(0, 12) };
}

function adFrame(id: string, name: string, preset: PresetKey, i: Inputs, heading: string, body: string | null, cta: string): Frame {
  const c = colors(i);
  const { width: W, height: H } = PRESETS[preset];
  const photo = i.photos[0] ?? null;
  const wide = W > H * 1.3;
  const layers: Layer[] = [];
  const textX = wide && photo ? W * 0.52 : W * 0.08;
  const textW = wide && photo ? W * 0.42 : W * 0.84;
  if (photo) layers.push(L({ id: `${id}-photo`, name: 'Photo', type: 'image', x: 0, y: 0, w: wide ? W * 0.48 : W, h: wide ? H : H * 0.5, src: `asset:${photo}`, alt: `Photo from ${i.businessName}` }));
  const top = photo && !wide ? H * 0.54 : H * 0.18;
  const hs = Math.round(Math.min(W, H) * (wide ? 0.075 : 0.08));
  layers.push(L({ id: `${id}-heading`, name: 'Headline', type: 'text', x: textX, y: top, w: textW, h: hs * 3, text: heading, size: hs, weight: 800, color: c.onPrimary }));
  if (body) layers.push(L({ id: `${id}-body`, name: 'Text', type: 'text', x: textX, y: top + hs * 2.8, w: textW, h: hs * 3, text: body, size: Math.round(hs * 0.5), weight: 500, color: c.onPrimary }));
  layers.push(L({ id: `${id}-cta`, name: 'Call to action', type: 'cta', x: textX, y: H - Math.min(W, H) * 0.2, w: Math.min(textW, W * 0.5), h: Math.min(W, H) * 0.11, text: cta, size: Math.round(hs * 0.55), weight: 700, fill: c.secondary, color: c.onSecondary, radius: 24 }));
  return frame(id, name, preset, c.primary, layers);
}

export function adDoc(i: Inputs, template: string, title: string): LayeredDoc {
  const frames: Frame[] = [];
  if (template === 'blank') {
    const c = colors(i);
    frames.push(frame('ad-feed', 'Feed ad', 'square', c.primary, [L({ id: 'ad-feed-heading', name: 'Headline', type: 'text', x: 90, y: 420, w: 900, h: 200, text: i.businessName, size: 84, weight: 800, color: c.onPrimary })]));
  } else {
    const local = template === 'local';
    const heading = local ? `Visit ${i.businessName}` : i.businessName;
    const body = local ? [i.location, i.hours].filter(Boolean).join(' · ').slice(0, 200) || null : firstSentence(i.whyPick ?? i.different, 140);
    const cta = local ? 'Get directions' : 'Get in touch';
    frames.push(adFrame('ad-feed', 'Feed ad', 'square', i, heading, body, cta));
    frames.push(adFrame('ad-story', 'Story ad', 'story', i, heading, body, cta));
    frames.push(adFrame('ad-link', 'Link ad', 'link', i, heading, body, cta));
  }
  return { schema: SCHEMA, kind: 'ad', title, draft: true, palette: i.palette.length ? i.palette.slice(0, 8) : NEUTRAL, provenance: provenance(i), frames };
}

export function buildDoc(kind: Kind, template: string, i: Inputs, title: string): DesignDoc {
  if (kind === 'website') return websiteDoc(i, template, title);
  if (kind === 'logo') return logoDoc(i, template, title);
  if (kind === 'social') return socialDoc(i, template, title);
  return adDoc(i, template, title);
}
