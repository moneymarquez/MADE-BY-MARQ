import { z } from 'zod';

// Design Studio document model (master brief §7 Design Studio, §6 mockups;
// run 2 WS-D). A design is an editable STRUCTURED source, never a flat
// image:
//   website  pages → sections → elements (nav, headline, text, image,
//            button, form), each with style props (color, font, size,
//            weight, alignment, spacing, dimensions, offset position).
//   logo / social / ad  frames (standard sizes) → layers (rect, ellipse,
//            text, image, call to action) with position, size, rotation,
//            fill, stroke, typography.
// Every value that reaches CSS or SVG is a validated number, a #RRGGBB
// color or an enum, so the renderer never emits free text into styles.
// Images are references to the client's own uploads (`asset:<uuid>`),
// checked against the client on save and on render.

export const SCHEMA = 1;
export const MAX_DOC_BYTES = 300_000;

export const FONTS = {
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  serif: 'Georgia, "Times New Roman", Times, serif',
  rounded: 'ui-rounded, "Arial Rounded MT Bold", system-ui, sans-serif',
  condensed: '"Arial Narrow", "Roboto Condensed", system-ui, sans-serif',
  mono: 'ui-monospace, Menlo, Consolas, monospace',
} as const;
export type FontKey = keyof typeof FONTS;
const fontKeys = Object.keys(FONTS) as [FontKey, ...FontKey[]];

export const PRESETS = {
  square: { label: 'Feed post 1:1', width: 1080, height: 1080 },
  portrait: { label: 'Feed portrait 4:5', width: 1080, height: 1350 },
  story: { label: 'Story or reel 9:16', width: 1080, height: 1920 },
  link: { label: 'Link ad 1.91:1', width: 1200, height: 628 },
  cover: { label: 'Profile cover 3:1', width: 1500, height: 500 },
  profile: { label: 'Profile picture', width: 400, height: 400 },
  logo: { label: 'Logo 2:1', width: 1200, height: 600 },
  icon: { label: 'Icon mark', width: 512, height: 512 },
  brand: { label: 'Brand board', width: 1600, height: 900 },
  custom: { label: 'Custom size', width: 0, height: 0 },
} as const;
export type PresetKey = keyof typeof PRESETS;
const presetKeys = Object.keys(PRESETS) as [PresetKey, ...PresetKey[]];

export const KINDS = ['website', 'logo', 'social', 'ad'] as const;
export type Kind = (typeof KINDS)[number];

export const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
export const ID_RE = /^[a-z][a-z0-9-]{0,40}$/;
export const ASSET_RE = /^asset:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
/** Links in a mockup: in-page anchors, site paths, https, mailto and tel. */
export const HREF_RE = /^(|#[a-z0-9-]{0,60}|\/[A-Za-z0-9/_-]{0,120}|https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9/_.~%-]*)?|mailto:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+|tel:\+?[0-9 -]{3,20})$/;

const hex = z.string().regex(HEX_RE, 'Colors are #RRGGBB codes.');
const id = z.string().regex(ID_RE, 'Ids are lower-case letters, digits and dashes.');
const text = (max: number) => z.string().max(max);
const num = (min: number, max: number) => z.number().finite().min(min).max(max);
const href = z.string().max(300).regex(HREF_RE, 'Links must be #anchors, /paths, https, mailto or tel.');
const src = z.string().max(60).refine((s) => s === '' || ASSET_RE.test(s), 'Images must be one of the client’s uploads.');
const weight = z.union([z.literal(300), z.literal(400), z.literal(500), z.literal(600), z.literal(700), z.literal(800)]);
const align = z.enum(['left', 'center', 'right']);

export const styleSchema = z.object({
  color: hex.optional(),
  background: hex.optional(),
  font: z.enum(fontKeys).optional(),
  size: num(8, 160).optional(),
  weight: weight.optional(),
  lineHeight: num(0.8, 3).optional(),
  align: align.optional(),
  padY: num(0, 240).optional(),
  padX: num(0, 240).optional(),
  marginTop: num(0, 240).optional(),
  marginBottom: num(0, 240).optional(),
  width: num(10, 100).optional(),
  height: num(0, 1600).optional(),
  radius: num(0, 120).optional(),
  offsetX: num(-400, 400).optional(),
  offsetY: num(-400, 400).optional(),
}).strict();
export type Style = z.infer<typeof styleSchema>;

const base = { id, style: styleSchema.default({}) };
export const elementSchema = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('nav'), brand: text(80), links: z.array(z.object({ label: text(40), href }).strict()).max(8) }).strict(),
  z.object({ ...base, type: z.literal('headline'), text: text(300), level: z.union([z.literal(1), z.literal(2), z.literal(3)]) }).strict(),
  z.object({ ...base, type: z.literal('text'), text: text(2000) }).strict(),
  z.object({ ...base, type: z.literal('image'), src, alt: text(200) }).strict(),
  z.object({ ...base, type: z.literal('button'), label: text(60), href }).strict(),
  z.object({ ...base, type: z.literal('form'), fields: z.array(z.object({ label: text(60), kind: z.enum(['text', 'email', 'tel', 'textarea']) }).strict()).max(8), submit: text(40) }).strict(),
]);
export type Element = z.infer<typeof elementSchema>;
export const ELEMENT_TYPES = ['nav', 'headline', 'text', 'image', 'button', 'form'] as const;

export const sectionSchema = z.object({
  id, name: text(60).min(1), layout: z.enum(['stack', 'split', 'grid']), style: styleSchema.default({}),
  elements: z.array(elementSchema).max(40),
}).strict();
export type Section = z.infer<typeof sectionSchema>;

export const pageSchema = z.object({
  id, name: text(60).min(1), slug: z.string().regex(/^[a-z0-9-]{0,40}$/), sections: z.array(sectionSchema).max(30),
}).strict();

export const layerSchema = z.object({
  id, name: text(60).min(1), type: z.enum(['rect', 'ellipse', 'text', 'image', 'cta']),
  x: num(-4000, 8000), y: num(-4000, 8000), w: num(1, 8000), h: num(1, 8000),
  rotation: num(-360, 360).default(0), opacity: num(0, 1).default(1), hidden: z.boolean().default(false),
  fill: hex.nullable().default(null), stroke: hex.nullable().default(null), strokeWidth: num(0, 100).default(0), radius: num(0, 2000).default(0),
  text: text(500).default(''), font: z.enum(fontKeys).default('sans'), size: num(4, 600).default(48), weight: weight.default(600),
  color: hex.default('#111111'), align: align.default('left'), src: src.default(''), alt: text(200).default(''), fit: z.enum(['cover', 'contain']).default('cover'),
}).strict();
export type Layer = z.infer<typeof layerSchema>;

export const frameSchema = z.object({
  id, name: text(60).min(1), preset: z.enum(presetKeys), width: num(16, 4000), height: num(16, 4000), background: hex,
  layers: z.array(layerSchema).max(80),
}).strict();
export type Frame = z.infer<typeof frameSchema>;

const provenance = z.object({
  submissionId: z.string().max(40).nullable(),
  used: z.array(text(200)).max(40),
  missing: z.array(text(200)).max(40),
}).strict();

const common = {
  schema: z.literal(SCHEMA), title: text(160).min(1), draft: z.boolean(),
  palette: z.array(hex).max(8), provenance: provenance.optional(),
};

export const websiteDocSchema = z.object({
  ...common, kind: z.literal('website'),
  fonts: z.object({ heading: z.enum(fontKeys), body: z.enum(fontKeys) }).strict(),
  pages: z.array(pageSchema).min(1).max(10),
}).strict();
export const layeredDocSchema = z.object({
  ...common, kind: z.enum(['logo', 'social', 'ad']),
  frames: z.array(frameSchema).min(1).max(12),
}).strict();

export const docSchema = z.union([websiteDocSchema, layeredDocSchema]).superRefine((d, ctx) => {
  const seen = new Set<string>();
  for (const x of allIds(d as DesignDoc)) {
    if (seen.has(x)) ctx.addIssue({ code: 'custom', message: `The id "${x}" is used twice.` });
    seen.add(x);
  }
});
export type WebsiteDoc = z.infer<typeof websiteDocSchema>;
export type LayeredDoc = z.infer<typeof layeredDocSchema>;
export type DesignDoc = WebsiteDoc | LayeredDoc;

export function allIds(d: DesignDoc): string[] {
  if (d.kind === 'website') return d.pages.flatMap((p) => [p.id, ...p.sections.flatMap((s) => [s.id, ...s.elements.map((e) => e.id)])]);
  return d.frames.flatMap((f) => [f.id, ...f.layers.map((l) => l.id)]);
}

/** A human label for an element / layer id ("Headline: Harbor Dental"). */
export function labelOf(d: DesignDoc, elementId: string): string | null {
  const cut = (s: string) => (s.length > 60 ? `${s.slice(0, 57)}…` : s);
  if (d.kind === 'website') {
    for (const p of d.pages) {
      if (p.id === elementId) return `Page: ${p.name}`;
      for (const s of p.sections) {
        if (s.id === elementId) return `Section: ${s.name}`;
        const e = s.elements.find((x) => x.id === elementId);
        if (e) {
          const t = e.type === 'nav' ? e.brand : e.type === 'headline' || e.type === 'text' ? e.text : e.type === 'button' ? e.label : e.type === 'image' ? e.alt : e.submit;
          return cut(`${e.type[0]!.toUpperCase()}${e.type.slice(1)}${t ? `: ${t}` : ''} (${s.name})`);
        }
      }
    }
    return null;
  }
  for (const f of d.frames) {
    if (f.id === elementId) return `Frame: ${f.name}`;
    const l = f.layers.find((x) => x.id === elementId);
    if (l) return cut(`Layer: ${l.name} (${f.name})`);
  }
  return null;
}

/** Every asset id referenced by a document. */
export function assetIds(d: DesignDoc): string[] {
  const out = new Set<string>();
  const add = (s: string) => { const m = ASSET_RE.exec(s); if (m) out.add(m[1]!); };
  if (d.kind === 'website') for (const p of d.pages) for (const s of p.sections) for (const e of s.elements) { if (e.type === 'image') add(e.src); }
  else for (const f of d.frames) for (const l of f.layers) add(l.src);
  return [...out];
}

/** Parses and validates a document; throws a list of readable problems. */
export function parseDoc(raw: unknown): { ok: true; doc: DesignDoc } | { ok: false; problems: string[] } {
  const size = Buffer.byteLength(JSON.stringify(raw ?? null), 'utf8');
  if (size > MAX_DOC_BYTES) return { ok: false, problems: [`The design is too large (${Math.round(size / 1000)} KB; the limit is ${MAX_DOC_BYTES / 1000} KB).`] };
  const r = docSchema.safeParse(raw);
  if (r.success) return { ok: true, doc: r.data as DesignDoc };
  return { ok: false, problems: r.error.issues.slice(0, 10).map((i) => `${i.path.join('.') || 'document'}: ${i.message}`) };
}
