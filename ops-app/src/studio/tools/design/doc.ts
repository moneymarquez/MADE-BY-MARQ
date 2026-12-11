// Client-side view of the Design Studio document model (the server's
// server/ops/studio-tools/design/model.ts is the authority and validates
// every save and render). Pure helpers for immutable edits.

export type FontKey = 'sans' | 'serif' | 'rounded' | 'condensed' | 'mono';
export const FONT_LABELS: Record<FontKey, string> = { sans: 'Sans serif', serif: 'Serif', rounded: 'Rounded', condensed: 'Condensed', mono: 'Monospace' };
export const WEIGHTS = [300, 400, 500, 600, 700, 800] as const;

export interface Style {
  color?: string; background?: string; font?: FontKey; size?: number; weight?: number; lineHeight?: number; align?: 'left' | 'center' | 'right';
  padY?: number; padX?: number; marginTop?: number; marginBottom?: number; width?: number; height?: number; radius?: number; offsetX?: number; offsetY?: number;
}
export type Element =
  | { id: string; type: 'nav'; brand: string; links: Array<{ label: string; href: string }>; style: Style }
  | { id: string; type: 'headline'; text: string; level: 1 | 2 | 3; style: Style }
  | { id: string; type: 'text'; text: string; style: Style }
  | { id: string; type: 'image'; src: string; alt: string; style: Style }
  | { id: string; type: 'button'; label: string; href: string; style: Style }
  | { id: string; type: 'form'; fields: Array<{ label: string; kind: 'text' | 'email' | 'tel' | 'textarea' }>; submit: string; style: Style };
export type ElementType = Element['type'];
export interface Section { id: string; name: string; layout: 'stack' | 'split' | 'grid'; style: Style; elements: Element[] }
export interface Page { id: string; name: string; slug: string; sections: Section[] }
export interface Layer {
  id: string; name: string; type: 'rect' | 'ellipse' | 'text' | 'image' | 'cta'; x: number; y: number; w: number; h: number; rotation: number; opacity: number; hidden: boolean;
  fill: string | null; stroke: string | null; strokeWidth: number; radius: number; text: string; font: FontKey; size: number; weight: number; color: string;
  align: 'left' | 'center' | 'right'; src: string; alt: string; fit: 'cover' | 'contain';
}
export interface Frame { id: string; name: string; preset: string; width: number; height: number; background: string; layers: Layer[] }
interface Common { schema: 1; title: string; draft: boolean; palette: string[]; provenance?: { submissionId: string | null; used: string[]; missing: string[] } }
export interface WebsiteDoc extends Common { kind: 'website'; fonts: { heading: FontKey; body: FontKey }; pages: Page[] }
export interface LayeredDoc extends Common { kind: 'logo' | 'social' | 'ad'; frames: Frame[] }
export type DesignDoc = WebsiteDoc | LayeredDoc;

export const PRESETS: Record<string, { label: string; width: number; height: number }> = {
  square: { label: 'Feed post 1:1 (1080 × 1080)', width: 1080, height: 1080 },
  portrait: { label: 'Feed portrait 4:5 (1080 × 1350)', width: 1080, height: 1350 },
  story: { label: 'Story or reel 9:16 (1080 × 1920)', width: 1080, height: 1920 },
  link: { label: 'Link ad 1.91:1 (1200 × 628)', width: 1200, height: 628 },
  cover: { label: 'Profile cover 3:1 (1500 × 500)', width: 1500, height: 500 },
  profile: { label: 'Profile picture (400 × 400)', width: 400, height: 400 },
  logo: { label: 'Logo 2:1 (1200 × 600)', width: 1200, height: 600 },
  icon: { label: 'Icon mark (512 × 512)', width: 512, height: 512 },
  brand: { label: 'Brand board (1600 × 900)', width: 1600, height: 900 },
  custom: { label: 'Custom size', width: 0, height: 0 },
};

export const KIND_LABEL: Record<string, string> = { website: 'Website', logo: 'Logo and brand kit', social: 'Social profile and posts', ad: 'Ad creatives' };
export const STATUS_LABEL: Record<string, string> = { draft: 'Draft', in_review: 'In review', approved: 'Approved' };

export const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** A fresh id that is not used in the document. */
export function newId(d: DesignDoc, prefix: string): string {
  const used = new Set(allIds(d));
  for (let i = 1; ; i++) { const id = `${prefix}-${i}`; if (!used.has(id)) return id; }
}

/** Hands out several fresh ids in one edit. */
export function idMaker(d: DesignDoc) {
  const used = new Set(allIds(d));
  return (prefix: string) => { for (let i = 1; ; i++) { const id = `${prefix}-${i}`; if (!used.has(id)) { used.add(id); return id; } } };
}

export function allIds(d: DesignDoc): string[] {
  if (d.kind === 'website') return d.pages.flatMap((p) => [p.id, ...p.sections.flatMap((s) => [s.id, ...s.elements.map((e) => e.id)])]);
  return d.frames.flatMap((f) => [f.id, ...f.layers.map((l) => l.id)]);
}

export type Found =
  | { kind: 'page'; page: Page }
  | { kind: 'section'; page: Page; section: Section; index: number }
  | { kind: 'element'; page: Page; section: Section; element: Element; index: number }
  | { kind: 'frame'; frame: Frame; index: number }
  | { kind: 'layer'; frame: Frame; layer: Layer; index: number };

export function find(d: DesignDoc, id: string | null): Found | null {
  if (!id) return null;
  if (d.kind === 'website') {
    for (const page of d.pages) {
      if (page.id === id) return { kind: 'page', page };
      for (const [si, section] of page.sections.entries()) {
        if (section.id === id) return { kind: 'section', page, section, index: si };
        const index = section.elements.findIndex((e) => e.id === id);
        if (index >= 0) return { kind: 'element', page, section, element: section.elements[index]!, index };
      }
    }
    return null;
  }
  for (const [fi, frame] of d.frames.entries()) {
    if (frame.id === id) return { kind: 'frame', frame, index: fi };
    const index = frame.layers.findIndex((l) => l.id === id);
    if (index >= 0) return { kind: 'layer', frame, layer: frame.layers[index]!, index };
  }
  return null;
}

export function describe(f: Found): string {
  switch (f.kind) {
    case 'page': return `Page: ${f.page.name}`;
    case 'section': return `Section: ${f.section.name}`;
    case 'frame': return `Frame: ${f.frame.name}`;
    case 'layer': return `Layer: ${f.layer.name}`;
    case 'element': {
      const e = f.element;
      const t = e.type === 'nav' ? e.brand : e.type === 'headline' || e.type === 'text' ? e.text : e.type === 'button' ? e.label : e.type === 'image' ? e.alt : e.submit;
      const s = `${e.type[0]!.toUpperCase()}${e.type.slice(1)}${t ? `: ${t}` : ''}`;
      return s.length > 60 ? `${s.slice(0, 57)}…` : s;
    }
  }
}

/** Applies `fn` to a deep copy and returns it. */
export function edit(d: DesignDoc, fn: (x: DesignDoc) => void): DesignDoc {
  const x = clone(d);
  fn(x);
  return x;
}

export function move<T>(arr: T[], from: number, to: number) {
  if (to < 0 || to >= arr.length) return;
  const [it] = arr.splice(from, 1);
  arr.splice(to, 0, it!);
}

export function newElement(d: DesignDoc, type: ElementType): Element {
  const id = newId(d, type);
  switch (type) {
    case 'nav': return { id, type, brand: d.title.split(':').pop()!.trim().slice(0, 80), links: [{ label: 'Contact', href: '#contact' }], style: {} };
    case 'headline': return { id, type, text: 'New headline', level: 2, style: {} };
    case 'text': return { id, type, text: 'New text', style: {} };
    case 'image': return { id, type, src: '', alt: '', style: {} };
    case 'button': return { id, type, label: 'Button', href: '#contact', style: {} };
    case 'form': return { id, type, fields: [{ label: 'Your name', kind: 'text' }, { label: 'Email', kind: 'email' }], submit: 'Send', style: {} };
  }
}

export function newLayer(d: DesignDoc, f: Frame, type: Layer['type']): Layer {
  const w = Math.round(f.width * 0.5), h = type === 'text' || type === 'cta' ? Math.round(f.height * 0.12) : Math.round(f.height * 0.3);
  return {
    id: newId(d, type), name: { rect: 'Rectangle', ellipse: 'Ellipse', text: 'Text', image: 'Image', cta: 'Call to action' }[type], type,
    x: Math.round((f.width - w) / 2), y: Math.round((f.height - h) / 2), w, h, rotation: 0, opacity: 1, hidden: false,
    fill: type === 'rect' || type === 'ellipse' || type === 'cta' ? (d.palette[0] ?? '#1F2937') : null, stroke: null, strokeWidth: 0, radius: type === 'cta' ? 24 : 0,
    text: type === 'text' ? 'New text' : type === 'cta' ? 'Get in touch' : '', font: 'sans', size: Math.max(12, Math.round(Math.min(f.width, f.height) * 0.05)), weight: 600,
    color: '#111111', align: type === 'cta' ? 'center' : 'left', src: '', alt: '', fit: 'cover',
  };
}

/** Key-order independent JSON (the database stores documents as jsonb). */
export function stable(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`;
}
export const sameDoc = (a: unknown, b: unknown) => stable(a) === stable(b);
