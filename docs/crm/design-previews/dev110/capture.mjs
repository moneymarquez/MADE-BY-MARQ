// Renders the DEV-110 previews at 390, 820 and 1440 px, saves JPG screenshots
// and runs axe (wcag2a, wcag2aa, wcag21aa, which includes colour contrast) on
// every view. Also checks the drawer's keyboard behaviour and reduced motion.
// Local only: no network beyond 127.0.0.1. Exits 1 on any violation.
//
//   NODE_PATH=/opt/node-tools/node_modules node docs/crm/design-previews/dev110/capture.mjs
//
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const AXE = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8');
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..'); // serve design-previews/ so ../assets resolves
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain' };

const server = createServer(async (req, res) => {
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = resolve(ROOT, '.' + (p.endsWith('/') ? p + 'index.html' : p));
    if (!file.startsWith(ROOT)) throw new Error('outside');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(await readFile(file));
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/dev110/`;

const WIDTHS = [[390, 844], [820, 1180], [1440, 900]];
const VIEWS = [
  ['shell-overview', '', 'overview'],
  ['shell-drawer-open', '?open=drawer', 'overview'],
  ['components', '', 'components'],
  ['components-loading', '?loading=1', 'components'],
  ['sheet', '?open=sheet', 'components'],
  ['confirm-danger', '?open=confirm', 'components'],
  ['toast', '?open=toast', 'components'],
  ['empty-states', '', 'empty'],
  ['new-project-client', '?open=newproject&path=client', 'projects'],
  ['new-project-template', '?open=newproject&path=template', 'projects'],
  ['new-project-practice', '?open=newproject&path=practice', 'projects'],
  ['map-company', '', 'map'],
  ['map-company-list', '?mode=list', 'map'],
  ['map-client', '', 'client-map'],
  ['explain', '?open=explain', 'map'],
  ['catalog', '', 'catalog'],
  ['catalog-detail', '?open=catalog&code=SEO-02', 'catalog'],
  ['agents', '', 'agents'],
  ['diagnostic', '', 'diagnostic'],
];
const SHOTS = [];
for (const [name, q, hash] of VIEWS) for (const [w, h] of WIDTHS) SHOTS.push({ name: `${name}-${w}`, q, hash, w, h });
// D-25: pinned sidebar, expanded and collapsed; DEV-100 baseline bar.
for (const [name, q, hash] of [['pinned-overview', '?nav=pinned', 'overview'], ['pinned-collapsed-map', '?nav=pinned&collapsed=1', 'map'], ['pinned-client-map', '?nav=pinned', 'client-map']])
  SHOTS.push({ name: `${name}-1440`, q, hash, w: 1440, h: 900 });
SHOTS.push({ name: 'pinned-below-1100-drawer-820', q: '?nav=pinned&open=drawer', hash: 'overview', w: 820, h: 1180 });
for (const [w, h] of WIDTHS) SHOTS.push({ name: `current-bar-overview-${w}`, q: '?nav=bar', hash: 'overview', w, h });

const outDir = join(HERE, 'screenshots');
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });
const browser = await chromium.launch();
const report = [];
for (const s of SHOTS) {
  const ctx = await browser.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}${s.q}#${s.hash}`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(60);
  const overlay = s.q.includes('open=');
  if (!overlay) {
    const fullH = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: s.w, height: Math.max(s.h, fullH) });
    await page.evaluate(() => window.__drawEdges && window.__drawEdges());
  }
  await page.screenshot({ path: join(outDir, `${s.name}.jpg`), fullPage: !overlay, type: 'jpeg', quality: 70 });
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations
    .map((x) => ({ id: x.id, impact: x.impact, nodes: x.nodes.map((n) => n.target.join(' ')).slice(0, 5) })));
  if (errors.length) v.push({ id: 'page-error', impact: 'critical', nodes: errors });
  report.push({ shot: s.name, violations: v });
  console.log(`${s.name}: ${v.length ? v.map((x) => `${x.id}(${x.nodes.length})`).join(', ') : 'no axe violations'}`);
  await ctx.close();
}

// Behaviour checks: drawer focus in, Escape closes, focus back on the hamburger;
// sheet Escape returns focus to its opener; reduced motion removes transitions.
const checks = [];
for (const [w, h] of WIDTHS) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(`${base}#overview`);
  await page.focus('#menu');
  await page.keyboard.press('Enter');
  const inDrawer = await page.evaluate(() => !!document.activeElement.closest('#drawer') && document.activeElement.matches('.nav a'));
  const appInert = await page.evaluate(() => document.getElementById('app').inert === true);
  await page.keyboard.press('Escape');
  const closed = await page.evaluate(() => document.getElementById('drawer').hidden);
  const back = await page.evaluate(() => document.activeElement.id === 'menu');
  await page.goto(`${base}#components`);
  await page.focus('[data-view="components"] [data-open="confirm"]');
  await page.keyboard.press('Enter');
  const sheetOpen = await page.evaluate(() => !document.getElementById('sheet').hidden && !!document.activeElement.closest('#sheet'));
  await page.keyboard.press('Escape');
  const sheetBack = await page.evaluate(() => document.activeElement.matches('[data-open="confirm"]'));
  const dur = await page.evaluate(() => getComputedStyle(document.getElementById('drawer')).transitionDuration);
  const ok = inDrawer && appInert && closed && back && sheetOpen && sheetBack && /^0s/.test(dur);
  checks.push({ width: w, focusInDrawer: inDrawer, pageInert: appInert, escapeCloses: closed, focusReturnsToHamburger: back, sheetFocus: sheetOpen, sheetFocusReturns: sheetBack, reducedMotionTransition: dur, pass: ok });
  console.log(`keyboard/motion ${w}: ${ok ? 'pass' : 'FAIL ' + JSON.stringify(checks.at(-1))}`);
  await ctx.close();
}
await browser.close();
server.close();

let bytes = 0;
for (const f of await readdir(outDir)) bytes += (await stat(join(outDir, f))).size;
await writeFile(join(HERE, 'axe-report.json'), JSON.stringify({ rules: ['wcag2a', 'wcag2aa', 'wcag21aa'], views: report, behaviour: checks }, null, 2) + '\n');
const bad = report.filter((r) => r.violations.length);
const badChecks = checks.filter((c) => !c.pass);
console.log(`\nScreenshots: ${report.length}, ${(bytes / 1048576).toFixed(1)} MB`);
console.log(bad.length ? `${bad.length} of ${report.length} views have violations` : `All ${report.length} views pass axe WCAG 2.1 AA, including colour contrast.`);
console.log(badChecks.length ? `${badChecks.length} behaviour checks failed` : 'Drawer and sheet keyboard checks pass at all three widths.');
process.exit(bad.length || badChecks.length ? 1 : 0);
