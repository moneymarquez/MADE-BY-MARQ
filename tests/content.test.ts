import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PAGE_META } from '../src/seo';
import { OFFERS } from '../src/offers';
import { SHOW_PROOF } from '../src/config';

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
});
