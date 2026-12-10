// Renders the DEV-020 previews at 390, 820 and 1440 px in both surface
// variants, saves screenshots and runs axe (WCAG 2.1 AA, including colour
// contrast) on every combination. Local only: no network beyond 127.0.0.1.
//
//   NODE_PATH=<dir with playwright and axe-core> node docs/crm/design-previews/capture.mjs
//
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const AXE = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8');
const ROOT = dirname(fileURLToPath(import.meta.url));
const TYPES = { '.html': 'text/html', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain' };

const server = createServer(async (req, res) => {
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = join(ROOT, p === '/' ? 'index.html' : p);
    if (!file.startsWith(ROOT)) throw new Error('outside');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(await readFile(file));
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const WIDTHS = [[390, 844], [820, 1180], [1440, 900]];
const SHOTS = [];
for (const screen of ['overview', 'outreach', 'client', 'billing'])
  for (const surface of ['white', 'cream'])
    for (const [w, h] of WIDTHS) SHOTS.push({ name: `${screen}-${surface}-${w}`, q: `?surface=${surface}`, screen, w, h });
SHOTS.push({ name: 'outreach-list-white-1440', q: '?surface=white&view=list', screen: 'outreach', w: 1440, h: 900 });
SHOTS.push({ name: 'outreach-forecast-white-1440', q: '?surface=white&view=forecast', screen: 'outreach', w: 1440, h: 900 });
SHOTS.push({ name: 'overview-white-1440-mbm-headline', q: '?surface=white&headline=mbm', screen: 'overview', w: 1440, h: 900 });

await mkdir(join(ROOT, 'screenshots'), { recursive: true });
const browser = await chromium.launch();
const report = [];
for (const s of SHOTS) {
  const ctx = await browser.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: s.w === 1440 ? 1 : 2 });
  const page = await ctx.newPage();
  await page.goto(`${base}${s.q}#${s.screen}`);
  await page.evaluate(() => document.fonts.ready);
  // Grow the viewport to the page height so the sticky mobile bar and
  // sidebar render where a reader expects them in a full-page image.
  const fullH = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: s.w, height: Math.max(s.h, fullH) });
  await page.screenshot({ path: join(ROOT, 'screenshots', `${s.name}.jpg`), fullPage: true, type: 'jpeg', quality: 82 });
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations
    .map((x) => ({ id: x.id, impact: x.impact, nodes: x.nodes.map((n) => n.target.join(' ')).slice(0, 5) })));
  report.push({ shot: s.name, violations: v });
  console.log(`${s.name}: ${v.length ? v.map((x) => `${x.id}(${x.nodes.length})`).join(', ') : 'no axe violations'}`);
  await ctx.close();
}
await browser.close();
server.close();
await writeFile(join(ROOT, 'axe-report.json'), JSON.stringify(report, null, 2) + '\n');
const bad = report.filter((r) => r.violations.length);
console.log(bad.length ? `\n${bad.length} of ${report.length} views have violations` : `\nAll ${report.length} views pass axe WCAG 2.1 AA, including colour contrast.`);
process.exit(bad.length ? 1 : 0);
