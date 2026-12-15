import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PAGE_META } from '../src/seo';
import { OFFERS } from '../src/offers';
import { INSTAGRAM_URL, SHOW_PROOF } from '../src/config';

// Guards for the public site's content rules. The offers are inquiry-led, so
// no page, metadata or structured data may carry a price, starting price,
// installment amount or price placeholder.

const root = join(__dirname, '..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|css|html)$/.test(p) ? [p] : [];
  });
}

const PUBLIC_SOURCES = [...files(join(root, 'src')), join(root, 'index.html')];

const PRICE = [
  /\$\s?\d/, // $500, $ 1,000
  /\d\s?(usd|dollars)\b/i,
  /\b(starting at|starts at|from only|per month|\/mo\b|\/month)\b/i,
  /\$X|\$\{?price/i, // placeholders
];

describe('public content', () => {
  it.each(PUBLIC_SOURCES.map((p) => [p.slice(root.length + 1), p]))('%s has no prices', (_name, path) => {
    const text = readFileSync(path, 'utf8');
    for (const re of PRICE) expect(text, `matched ${re}`).not.toMatch(re);
  });

  it('every route has a short, distinct title and description', () => {
    const titles = new Set<string>();
    for (const [route, meta] of Object.entries(PAGE_META)) {
      expect(meta.title.length, route).toBeLessThanOrEqual(60);
      expect(meta.description.length, route).toBeLessThanOrEqual(160);
      expect(titles.has(meta.title), `duplicate title ${meta.title}`).toBe(false);
      titles.add(meta.title);
    }
  });

  it('keeps the existing deep links routable', () => {
    for (const route of ['/', '/how-it-works', '/about', '/contact', '/audit', '/results', '/work', '/services']) {
      expect(PAGE_META[route], route).toBeDefined();
    }
  });

  it('lists exactly the three approved offers', () => {
    expect(OFFERS.map((o) => o.name)).toEqual(['Revamp', 'Build & Scale', 'Full Scale']);
  });

  it('keeps placeholder proof switched off', () => {
    expect(SHOW_PROOF).toBe(false);
  });

  it('keeps the approved headline verbatim', () => {
    const home = readFileSync(join(root, 'src/pages/Home.tsx'), 'utf8');
    expect(home).toContain('<span>Good design.</span>');
    expect(home).toContain('<span>Better business.</span>');
  });

  it('uses the reference copy for the three offers, line breaks included', () => {
    expect(OFFERS.map((o) => o.summaryLines)).toEqual([
      ['Refresh and refine your existing', 'site to look sharper, work better,', 'and support growth.'],
      ['A custom website and growth', 'foundation designed to attract,', 'convert, and grow with you.'],
      ['A complete web, marketing, and', 'automation system to run and', 'grow your business more effectively.'],
    ]);
    for (const o of OFFERS) expect(o.summary).toBe(o.summaryLines.join(' '));
  });

  it('keeps the reference text on the home page', () => {
    const home = readFileSync(join(root, 'src/pages/Home.tsx'), 'utf8');
    expect(home).toContain('Websites, marketing, and automation for businesses ready to grow.');
    expect(home).toContain('View the work');
    expect(home).toContain('Featured work');
    expect(home).toContain('Ways to work together');
    // The old closing section moved to the footer (#78).
    expect(home).not.toContain('Tell me what you’re building.');
    // Home navigation: Work, Services, Learn, About.
    expect(home).toMatch(/\['\/work', 'Work'\],\s*\['\/services', 'Services'\],\s*\['\/learn', 'Learn'\],\s*\['\/about', 'About'\],\s*\]/);
  });

  it('closes every page with the footer call to action and a real Learn link', () => {
    const chrome = readFileSync(join(root, 'src/components/Chrome.tsx'), 'utf8');
    expect(chrome).toContain('Turn your idea into a sellable reality.');
    expect(chrome).toMatch(/href="#\/launch"[\s\S]{0,200}Launch my idea/);
    expect(chrome).toContain('Find your bottleneck');
    expect(chrome).toContain('<a href="#/learn">Learn</a>');
    // Site navigation includes Learn.
    expect(chrome).toMatch(/\['\/services', 'Services'\],\s*\['\/learn', 'Learn'\],/);
    for (const route of ['/launch', '/learn']) expect(PAGE_META[route], route).toBeDefined();
  });

  it('leaves Instagram as "Soon" until the handle is given (#78)', () => {
    expect(INSTAGRAM_URL).toBe('');
  });

  it('never names a home town on the public site (#78)', () => {
    const sources = [...files(join(root, 'src')), join(root, 'index.html'), ...files(join(root, 'public'))];
    for (const p of sources) expect(readFileSync(p, 'utf8'), p).not.toMatch(/\bSandy\b/);
  });

  it('labels Canyon Supply as a concept, never a client', () => {
    const config = readFileSync(join(root, 'src/config.ts'), 'utf8');
    expect(config).toContain("label: 'Storefront concept'");
    expect(config).toContain('isConcept: true');
  });

  it('has retired the charcoal theme that hid the approved cream hero', () => {
    const css = readFileSync(join(root, 'src/index.css'), 'utf8');
    const app = readFileSync(join(root, 'src/App.tsx'), 'utf8');
    expect(css).not.toContain('.mbm-dark');
    expect(app).not.toContain('mbm-dark');
    expect(app).toContain('useRetireLegacyTheme()');
  });
});
