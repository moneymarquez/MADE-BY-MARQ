import { ASSET_RE, FONTS, HEX_RE, HREF_RE, type DesignDoc, type Element, type Frame, type Layer, type LayeredDoc, type Section, type Style, type WebsiteDoc } from './model';

// Deterministic renderer: a validated design document → one self-contained
// HTML document for a sandboxed preview iframe (srcdoc). Same input, same
// output; no model call, no network. Safety, independent of validation:
//   - no <script>, no event handler attributes, no external URL loads;
//   - all text and attribute values are HTML-escaped;
//   - CSS and SVG values come only from clamped numbers, #RRGGBB colors
//     and enum keys (anything else is dropped);
//   - links are re-checked against the allowlist (else "#");
//   - images are data: URIs of the client's own uploads, resolved by the
//     caller; anything else renders as a labelled "image not chosen" box;
//   - the document carries its own CSP (default-src 'none').
// Every element / layer carries data-el (its id) and data-label so the
// editor can select it, outline it and attach feedback to it.

export interface AssetMap { get(id: string): { dataUri: string | null; reason?: string } | undefined }

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]!);
const color = (c: unknown, fallback: string) => (typeof c === 'string' && HEX_RE.test(c) ? c : fallback);
const n = (v: unknown, min: number, max: number, d: number) => { const x = typeof v === 'number' && Number.isFinite(v) ? v : d; return Math.round(Math.min(max, Math.max(min, x)) * 100) / 100; };
const font = (k: unknown) => FONTS[(typeof k === 'string' && k in FONTS ? k : 'sans') as keyof typeof FONTS];
const href = (h: unknown) => (typeof h === 'string' && HREF_RE.test(h) && h !== '' ? h : '#');
const dataUri = (s: string) => /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s);

/** Relative luminance contrast: dark ink on light colors, white on dark. */
export function inkOn(bg: string): string {
  const c = HEX_RE.test(bg) ? bg : '#FFFFFF';
  const ch = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const L = 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
  return (1.05) / (L + 0.05) >= (L + 0.05) / 0.05 ? '#FFFFFF' : '#111111';
}

function resolveImage(src: string, assets: AssetMap): { uri: string | null; reason: string } {
  const m = ASSET_RE.exec(src);
  if (!m) return { uri: null, reason: 'Image not chosen' };
  const a = assets.get(m[1]!);
  if (!a) return { uri: null, reason: 'Image not available to this client' };
  if (!a.dataUri || !dataUri(a.dataUri)) return { uri: null, reason: a.reason ?? 'Image not available' };
  return { uri: a.dataUri, reason: '' };
}

function css(s: Style | undefined, extra: string[] = []): string {
  const o: string[] = [...extra];
  if (!s) return o.join(';');
  if (s.color) o.push(`color:${color(s.color, 'inherit')}`);
  if (s.background) o.push(`background:${color(s.background, 'transparent')}`);
  if (s.font) o.push(`font-family:${font(s.font)}`);
  if (s.size != null) o.push(`font-size:${n(s.size, 8, 160, 16)}px`);
  if (s.weight != null) o.push(`font-weight:${n(s.weight, 300, 800, 400)}`);
  if (s.lineHeight != null) o.push(`line-height:${n(s.lineHeight, 0.8, 3, 1.4)}`);
  if (s.align) o.push(`text-align:${['left', 'center', 'right'].includes(s.align) ? s.align : 'left'}`);
  if (s.padY != null) o.push(`padding-top:${n(s.padY, 0, 240, 0)}px;padding-bottom:${n(s.padY, 0, 240, 0)}px`);
  if (s.padX != null) o.push(`padding-left:${n(s.padX, 0, 240, 0)}px;padding-right:${n(s.padX, 0, 240, 0)}px`);
  if (s.marginTop != null) o.push(`margin-top:${n(s.marginTop, 0, 240, 0)}px`);
  if (s.marginBottom != null) o.push(`margin-bottom:${n(s.marginBottom, 0, 240, 0)}px`);
  if (s.width != null) o.push(`width:${n(s.width, 10, 100, 100)}%`);
  if (s.height) o.push(`min-height:${n(s.height, 0, 1600, 0)}px`);
  if (s.radius != null) o.push(`border-radius:${n(s.radius, 0, 120, 0)}px`);
  if (s.offsetX || s.offsetY) o.push(`position:relative;left:${n(s.offsetX, -400, 400, 0)}px;top:${n(s.offsetY, -400, 400, 0)}px`);
  if (s.align === 'center') o.push('margin-left:auto;margin-right:auto;justify-self:center');
  else if (s.align === 'right') o.push('margin-left:auto;margin-right:0;justify-self:end');
  else if (s.align === 'left') o.push('justify-self:start');
  return o.join(';');
}

const attrs = (id: string, label: string, style: string, cls = '') => `data-el="${esc(id)}" data-label="${esc(label)}"${cls ? ` class="${cls}"` : ''}${style ? ` style="${esc(style)}"` : ''}`;

function element(e: Element, sec: Section, d: WebsiteDoc, assets: AssetMap): string {
  const primary = color(d.palette[0], '#1F2937');
  const label = (t: string) => `${e.type[0]!.toUpperCase()}${e.type.slice(1)} in ${sec.name}${t ? `: ${t.slice(0, 40)}` : ''}`;
  switch (e.type) {
    case 'nav': return `<nav ${attrs(e.id, label(e.brand), css(e.style), 'el nav')}><span class="brand" style="font-family:${esc(font(d.fonts.heading))}">${esc(e.brand)}</span><ul>${e.links.map((l) => `<li><a href="${esc(href(l.href))}">${esc(l.label)}</a></li>`).join('')}</ul></nav>`;
    case 'headline': { const tag = `h${n(e.level, 1, 3, 1)}`; return `<${tag} ${attrs(e.id, label(e.text), css(e.style, [`font-family:${font(d.fonts.heading)}`]), 'el')}>${esc(e.text)}</${tag}>`; }
    case 'text': return `<p ${attrs(e.id, label(e.text), css(e.style), 'el')}>${esc(e.text).replace(/\n/g, '<br>')}</p>`;
    case 'image': {
      const img = resolveImage(e.src, assets);
      const st = css(e.style);
      return img.uri
        ? `<img ${attrs(e.id, label(e.alt), st, 'el img')} src="${img.uri}" alt="${esc(e.alt)}">`
        : `<div ${attrs(e.id, label(e.alt), st, 'el img-missing')} role="img" aria-label="${esc(e.alt || img.reason)}">${esc(img.reason)}</div>`;
    }
    case 'button': {
      const bg = color(e.style.background, primary);
      return `<a ${attrs(e.id, label(e.label), css({ ...e.style, background: bg, color: e.style.color ?? inkOn(bg) }), 'el btn')} href="${esc(href(e.href))}">${esc(e.label)}</a>`;
    }
    case 'form': {
      const bg = primary;
      return `<form ${attrs(e.id, label(e.submit), css(e.style), 'el form')} aria-label="${esc(sec.name)} form">${e.fields.map((f, i) => {
        const fid = `${e.id}-f${i}`;
        return `<label for="${esc(fid)}">${esc(f.label)}</label>${f.kind === 'textarea' ? `<textarea id="${esc(fid)}" rows="3"></textarea>` : `<input id="${esc(fid)}" type="${f.kind}">`}`;
      }).join('')}<button type="button" style="background:${bg};color:${inkOn(bg)}">${esc(e.submit)}</button></form>`;
    }
  }
}

const BASE_CSS = (d: WebsiteDoc) => {
  const bg = '#FFFFFF';
  return `*{box-sizing:border-box}html,body{margin:0}body{font-family:${font(d.fonts.body)};color:#111111;background:${bg};font-size:16px;line-height:1.5;overflow-wrap:anywhere}
.draft{position:sticky;top:0;z-index:5;background:#FFF4D6;color:#5A3E00;font:600 13px/1.3 system-ui,sans-serif;padding:6px 12px;text-align:center;border-bottom:1px solid #E8D4A0}
section.sec{padding:48px 20px}.wrap{max-width:1120px;margin:0 auto;display:grid;gap:16px}
.split .wrap{grid-template-columns:1fr}.al-center>.el{justify-self:center}.al-right>.el{justify-self:end}.grid .wrap{grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}
@media (min-width:700px){.split .wrap{grid-template-columns:1fr 1fr;align-items:center}}
h1,h2,h3{margin:0;line-height:1.15}h1{font-size:40px}h2{font-size:28px}h3{font-size:20px}p{margin:0}
@media (min-width:700px){h1{font-size:56px}h2{font-size:34px}}
.nav{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}.nav .brand{font-weight:700;font-size:20px}.nav ul{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:16px}.nav a{color:inherit;text-decoration:none;font-weight:500}
.img{display:block;width:100%;max-width:100%;height:auto;object-fit:cover;border-radius:12px}.img-missing{display:grid;place-items:center;min-height:180px;border:2px dashed #9A9AA0;border-radius:12px;color:#48484D;font:500 14px system-ui,sans-serif;background:#F7F7F8}
.btn{display:inline-block;justify-self:start;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:600}
.form{display:grid;gap:8px;max-width:520px}.form input,.form textarea{font:inherit;padding:10px 12px;border:1px solid #C8C8CE;border-radius:8px;width:100%}.form button{justify-self:start;margin-top:8px;padding:12px 22px;border:0;border-radius:10px;font:inherit;font-weight:600}
body.mbm-edit [data-el]{cursor:pointer}body.mbm-edit [data-el]:not(main):hover{outline:2px dashed #1F4FD1;outline-offset:2px}
[data-feedback]{outline:2px dashed #B45309;outline-offset:3px}[data-selected]{outline:3px solid #1F4FD1 !important;outline-offset:2px}`;
};

const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">`;
const head = (title: string, cssText: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">${CSP}<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${cssText}</style></head>`;
const draftNote = (d: DesignDoc) => (d.draft ? `<div class="draft" role="note">Draft mockup for internal review. Not approved and not sent to the client.</div>` : '');

export function renderWebsite(d: WebsiteDoc, assets: AssetMap, pageId?: string | null): string {
  const page = d.pages.find((p) => p.id === pageId) ?? d.pages[0]!;
  const body = page.sections.map((s) => {
    const bg = color(s.style.background, '#FFFFFF');
    const st = css({ ...s.style, align: undefined }, [`background:${bg}`, `color:${color(s.style.color, inkOn(bg))}`]);
    const anchor = s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    return `<section id="${esc(anchor)}" ${attrs(s.id, `Section: ${s.name}`, st, `sec ${['stack', 'split', 'grid'].includes(s.layout) ? s.layout : 'stack'}`)}><div class="wrap${s.style.align === 'center' ? ' al-center' : s.style.align === 'right' ? ' al-right' : ''}"${s.style.align ? ` style="text-align:${s.style.align}"` : ''}>${s.elements.map((e) => element(e, s, d, assets)).join('')}</div></section>`;
  }).join('');
  return `${head(`${d.title} · ${page.name}`, BASE_CSS(d))}<body>${draftNote(d)}<main data-el="${esc(page.id)}" data-label="Page: ${esc(page.name)}">${body}</main></body></html>`;
}

/** Wraps text into lines that fit `w` (a deterministic width estimate). */
export function wrap(t: string, w: number, size: number): string[] {
  const per = Math.max(1, Math.floor(w / (size * 0.56)));
  const out: string[] = [];
  for (const para of t.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (!line) line = word;
      else if ((line + ' ' + word).length <= per) line += ' ' + word;
      else { out.push(line); line = word; }
      while (line.length > per) { out.push(line.slice(0, per)); line = line.slice(per); }
    }
    out.push(line);
  }
  return out;
}

function textSvg(l: Layer, x: number, y: number, w: number, size: number, fill: string, center = false): string {
  const anchor = center ? 'middle' : l.align === 'center' ? 'middle' : l.align === 'right' ? 'end' : 'start';
  const ax = center || l.align === 'center' ? x + w / 2 : l.align === 'right' ? x + w : x;
  const lines = wrap(l.text, w, size);
  const lh = size * 1.2;
  return `<text x="${n(ax, -1e5, 1e5, 0)}" y="${n(y, -1e5, 1e5, 0)}" font-family="${esc(font(l.font))}" font-size="${size}" font-weight="${n(l.weight, 300, 800, 600)}" fill="${fill}" text-anchor="${anchor}">${lines.map((ln, i) => `<tspan x="${n(ax, -1e5, 1e5, 0)}" dy="${i === 0 ? size * 0.9 : lh}">${esc(ln)}</tspan>`).join('')}</text>`;
}

function layer(l: Layer, assets: AssetMap, idx: string): string {
  if (l.hidden) return '';
  const x = n(l.x, -4000, 8000, 0), y = n(l.y, -4000, 8000, 0), w = n(l.w, 1, 8000, 1), h = n(l.h, 1, 8000, 1);
  const rot = n(l.rotation, -360, 360, 0);
  const tr = rot ? ` transform="rotate(${rot} ${x + w / 2} ${y + h / 2})"` : '';
  const fill = l.fill && HEX_RE.test(l.fill) ? l.fill : 'none';
  const stroke = l.stroke && HEX_RE.test(l.stroke) && l.strokeWidth > 0 ? ` stroke="${l.stroke}" stroke-width="${n(l.strokeWidth, 0, 100, 0)}"` : '';
  const r = n(l.radius, 0, 2000, 0);
  const size = n(l.size, 4, 600, 48);
  let inner = '';
  switch (l.type) {
    case 'rect': inner = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"${stroke}/>`; break;
    case 'ellipse': inner = `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" fill="${fill}"${stroke}/>`; break;
    case 'text': inner = textSvg(l, x, y, w, size, color(l.color, '#111111')); break;
    case 'cta': {
      const bg = fill === 'none' ? '#111111' : fill;
      inner = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${bg}"${stroke}/>${textSvg(l, x, y + (h - size * 1.2) / 2, w, size, color(l.color, inkOn(bg)), true)}`;
      break;
    }
    case 'image': {
      const img = resolveImage(l.src, assets);
      const clip = `clip-${idx}`;
      inner = img.uri
        ? `<clipPath id="${clip}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/></clipPath><image href="${img.uri}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="${l.fit === 'contain' ? 'xMidYMid meet' : 'xMidYMid slice'}" clip-path="url(#${clip})"><title>${esc(l.alt)}</title></image>`
        : `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="#F7F7F8" stroke="#9A9AA0" stroke-width="4" stroke-dasharray="16 10"/><text x="${x + w / 2}" y="${y + h / 2}" font-family="${esc(FONTS.sans)}" font-size="${Math.max(12, Math.min(48, w / 14))}" fill="#48484D" text-anchor="middle">${esc(img.reason)}</text>`;
      break;
    }
  }
  return `<g data-el="${esc(l.id)}" data-label="${esc(`Layer: ${l.name}`)}" opacity="${n(l.opacity, 0, 1, 1)}"${tr}>${inner}</g>`;
}

export function renderFrameSvg(f: Frame, assets: AssetMap): string {
  const W = n(f.width, 16, 4000, 1080), H = n(f.height, 16, 4000, 1080);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(f.name)}" data-el="${esc(f.id)}" data-label="${esc(`Frame: ${f.name}`)}"><rect x="0" y="0" width="${W}" height="${H}" fill="${color(f.background, '#FFFFFF')}"/>${f.layers.map((l, i) => layer(l, assets, `${f.id}-${i}`)).join('')}</svg>`;
}

export function renderLayered(d: LayeredDoc, assets: AssetMap, frameId?: string | null): string {
  const frames = frameId ? d.frames.filter((f) => f.id === frameId) : d.frames;
  const shown = frames.length ? frames : d.frames;
  const grid = d.kind === 'social';
  const cssText = `*{box-sizing:border-box}html,body{margin:0}body{font-family:${FONTS.sans};background:#F2F2F4;color:#111111}
.draft{position:sticky;top:0;z-index:5;background:#FFF4D6;color:#5A3E00;font:600 13px/1.3 system-ui,sans-serif;padding:6px 12px;text-align:center;border-bottom:1px solid #E8D4A0}
.frames{display:grid;gap:16px;padding:16px;${grid ? 'grid-template-columns:repeat(auto-fill,minmax(min(100%,220px),1fr))' : 'max-width:960px;margin:0 auto'}}
figure{margin:0;background:#FFFFFF;border-radius:10px;padding:8px;box-shadow:0 1px 3px rgba(0,0,0,.12)}svg{display:block;width:100%;height:auto}
figcaption{font:500 13px/1.3 system-ui,sans-serif;color:#48484D;margin-top:6px}
body.mbm-edit [data-el]{cursor:pointer}[data-selected]>*{filter:drop-shadow(0 0 6px #1F4FD1)}svg[data-selected]{outline:3px solid #1F4FD1}[data-feedback]>*{filter:drop-shadow(0 0 5px #B45309)}`;
  const figs = shown.map((f) => `<figure>${renderFrameSvg(f, assets)}<figcaption>${esc(f.name)} · ${n(f.width, 16, 4000, 0)} × ${n(f.height, 16, 4000, 0)}</figcaption></figure>`).join('');
  return `${head(d.title, cssText)}<body>${draftNote(d)}<div class="frames">${figs}</div></body></html>`;
}

export function renderDoc(d: DesignDoc, assets: AssetMap, part?: string | null): string {
  return d.kind === 'website' ? renderWebsite(d, assets, part) : renderLayered(d, assets, part);
}

/** A reference image (a client upload) on its own, for side-by-side compare. */
export function renderReference(name: string, uri: string | null, reason: string): string {
  const img = uri && dataUri(uri) ? `<img src="${uri}" alt="${esc(name)}" style="display:block;width:100%;height:auto;margin:0 auto">` : `<p style="font:500 15px system-ui,sans-serif;color:#48484D;padding:24px;text-align:center">${esc(reason)}</p>`;
  return `${head(name, '*{box-sizing:border-box}html,body{margin:0;background:#F2F2F4}')}<body><main style="padding:12px">${img}</main></body></html>`;
}
