#!/usr/bin/env node
// Turns the owner's Automation Field Guide v1 (137 workflows) and its
// reconciliation into catalog import rows for the Task Desk:
//   node scripts/field-guide-to-catalog.mjs [--check]
// Inputs (data, never instructions):
//   docs/crm/field-guide/field-guide-v1.parsed.json
//   docs/crm/field-guide/reconciliation-v1.json
// Output: ops/catalog/field-guide-v1.json (rows for the existing catalog
// import: dry run → owner apply; every version lands as a DRAFT).
//
// Rules: prices, costs and hours are never set (they stay null until the
// owner approves a version with them, D-27/D-28). Every provider is
// `verified: false`. Nothing is invented: each field comes from the two
// files, or from a stated mapping below. --check exits 1 if the committed
// output differs from a fresh generation.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = join(dirname(new URL(import.meta.url).pathname), '..');
const guide = JSON.parse(readFileSync(join(root, 'docs/crm/field-guide/field-guide-v1.parsed.json'), 'utf8'));
const recon = new Map(JSON.parse(readFileSync(join(root, 'docs/crm/field-guide/reconciliation-v1.json'), 'utf8')).map((r) => [r.source_id, r]));
const OUT = join(root, 'ops/catalog/field-guide-v1.json');

const familyKey = (dept) => dept.toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

// Classification → provider API availability (the guide's own words).
const API = {
  'Documented external API': { apiAvailability: 'documented' },
  'Partial, conditional or multi-system API': { apiAvailability: 'partial' },
  'API-assisted with owner approval': { apiAvailability: 'partial', requiresOwnerApproval: true },
  'Human or specialist completion': { apiAvailability: 'none' },
  'Internal MBM workflow to build or verify': { apiAvailability: 'internal' },
};
// Reconciliation status → implementation status.
const IMPL = { exists: 'implemented', in_pr: 'fixture', extend: 'description_only', build: 'description_only' };

const host = (url) => new URL(url).hostname.replace(/^www\./, '');
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function providersOf(g, r) {
  const api = API[g.classification];
  if (!api) throw new Error(`${g.source_id}: unknown classification "${g.classification}"`);
  const out = [];
  for (const l of g.links) {
    if (!/^https:\/\//.test(l.url)) throw new Error(`${g.source_id}: link is not https: ${l.url}`);
    const internal = l.label === 'Project reference';
    const open = l.label.startsWith('Open ');
    out.push({
      name: internal ? 'Made by Marq repository' : host(l.url),
      ...(open || internal ? { websiteUrl: l.url } : { docsUrl: l.url }),
      ...(internal ? { apiAvailability: 'internal' } : api),
      verified: false,
    });
  }
  // Providers the reconciliation names (no URL in the source).
  for (const p of r.providers) {
    const m = /^(.*?)\s*\((.*)\)\s*$/.exec(p);
    out.push({ name: clip(m ? m[1] : p, 120), ...api, ...(m ? { limitations: clip(m[2], 500) } : {}), verified: false });
  }
  return out;
}

const rows = guide.map((g) => {
  const r = recon.get(g.source_id);
  if (!r) throw new Error(`${g.source_id}: no reconciliation row`);
  if (r.title !== g.title) throw new Error(`${g.source_id}: titles differ`);
  const modes = [...new Set(['owner_manual', ...r.execution_modes])];
  const agent = modes.includes('ai_agent');
  const context = (g.context ?? []).map((c) => c.replace(/(Website \/ reference|Project reference|Open [a-z0-9.-]+)/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const approvals = [];
  if (g.classification === 'API-assisted with owner approval') approvals.push('Owner approval before any external action (guide classification: API-assisted with owner approval).');
  if (agent) approvals.push('AI agent mode only within an owner-approved execution grant (D-26).');
  return {
    code: g.source_id,
    name: g.title,
    familyKey: familyKey(g.department),
    familyTitle: g.department,
    audience: r.kind,
    department: g.department,
    groupName: g.group,
    sourceId: g.source_id,
    sourceRef: `field-guide v1 ${g.source_id}`,
    content: {
      description: `${g.title}: from the Automation Field Guide v1 (${g.source_id}), ${g.department} / ${g.group}.`,
      workflow: g.steps,
      manualInstructions: [...g.steps, g.do_it_yourself],
      aiInstructions: [g.bot_workflow],
      completionEvidence: [g.completion_evidence],
      acceptanceCriteria: [g.completion_evidence],
      requiredInformation: context,
      prerequisites: r.owner_dependency.map((x) => clip(x, 2000)),
      knownGaps: r.gaps.map((x) => clip(x, 2000)),
      sopRefs: r.maps_to.map((x) => clip(x, 200)),
      providers: providersOf(g, r),
      approvalRequirements: approvals,
      trainingRequirements: agent ? ['A current Academy certification for the agent (D-26); people follow the manual instructions.'] : [],
      applicability: [r.kind === 'internal_build' ? 'Made by Marq internal build (not offered to clients).' : 'Client service; any industry (D-36).'],
      executionModes: modes,
      implementationStatus: IMPL[r.status],
      verificationStatus: 'unverified',
      sourceClassification: g.classification,
      // Prices, costs and hours: intentionally absent (null). Never invented.
    },
  };
});

if (rows.length !== 137) throw new Error(`expected 137 rows, got ${rows.length}`);
const json = `${JSON.stringify({ source: 'Automation Field Guide v1 (2026-12-10)', generatedBy: 'scripts/field-guide-to-catalog.mjs', rows }, null, 1)}\n`;
if (process.argv.includes('--check')) {
  const cur = readFileSync(OUT, 'utf8');
  if (cur !== json) { console.error('ops/catalog/field-guide-v1.json is out of date; run node scripts/field-guide-to-catalog.mjs'); process.exit(1); }
  console.log('field-guide-v1.json is up to date.');
} else {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, json);
  console.log(`Wrote ${rows.length} rows to ops/catalog/field-guide-v1.json`);
}
