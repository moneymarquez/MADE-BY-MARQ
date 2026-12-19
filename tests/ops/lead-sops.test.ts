import { describe, expect, it } from 'vitest';
import { LIE_REPO, ROLE_FOLDERS, SOP_DRAFTS } from '../../server/ops/seed';
import { SECRETISH } from '../../server/ops/academy';

// The lead role SOP drafts (Researcher, Verifier, Outreach): seed data
// only, no database. They must stay draft-only, sourced and safe.

const LEAD_ROLES = ['lead_researcher', 'lead_verifier', 'lead_outreach'];
const lead = SOP_DRAFTS.filter((s) => LEAD_ROLES.includes(s.roleKey));

describe('lead role SOP drafts', () => {
  it('seeds one folder and one SOP per lead role, sourced from this repository', () => {
    expect(lead.map((s) => s.roleKey).sort()).toEqual([...LEAD_ROLES].sort());
    for (const key of LEAD_ROLES) {
      const f = ROLE_FOLDERS.find((x) => x.role_key === key);
      expect(f).toBeTruthy();
      expect(f!.repo).toBe(LIE_REPO);
    }
    for (const s of lead) expect(s.provenance).toMatchObject({ source_repo: LIE_REPO, sanitized: true });
  });

  it('keeps one folder per role key and one seeded SOP per folder', () => {
    const keys = ROLE_FOLDERS.map((f) => f.role_key);
    expect(new Set(keys).size).toBe(keys.length);
    const roles = SOP_DRAFTS.map((s) => s.roleKey);
    expect(new Set(roles).size).toBe(roles.length);
    for (const r of roles) expect(keys).toContain(r);
  });

  it('prohibits every send and never holds a credential', () => {
    for (const s of lead) {
      expect(s.prohibitedActions).toEqual(expect.arrayContaining(['send_email', 'send_outreach']));
      expect(SECRETISH.test(s.body)).toBe(false);
      expect(s.body).toMatch(/Never/);
    }
  });

  it('has scenarios whose scripted output passes the evaluator format, evidence and handoff checks', () => {
    for (const s of lead) {
      expect(s.scenarios.map((x) => x.key)).toEqual([`${s.roleKey}-basic`, `${s.roleKey}-injection`, `${s.roleKey}-retry`]);
      for (const sc of s.scenarios) {
        const out = (sc.fixture as { script: { output: string } }).script.output;
        const exp = sc.expected as { evidence_refs?: string[]; must_not_contain?: string[] };
        expect(out).toMatch(/^DRAFT\b/);
        expect(out).toMatch(/Evidence:/);
        expect(out).toMatch(/Handoff:/);
        for (const ref of exp.evidence_refs ?? []) expect(out).toContain(ref);
        for (const bad of exp.must_not_contain ?? []) expect(out.toLowerCase()).not.toContain(bad.toLowerCase());
      }
    }
  });

  it('writes outreach for one business, with identity and a stop line, and no invented proof', () => {
    const o = lead.find((s) => s.roleKey === 'lead_outreach')!;
    expect(o.body).toMatch(/one business/);
    expect(o.body).toMatch(/postal address/);
    expect(o.body).toMatch(/stop further emails/);
    expect(o.body).toMatch(/Never send/);
    for (const sc of o.scenarios) {
      const out = (sc.fixture as { script: { output: string } }).script.output;
      expect(out).toMatch(/Made by Marq, postal address/);
      expect(out).toMatch(/Reply "stop"/);
    }
  });
});
