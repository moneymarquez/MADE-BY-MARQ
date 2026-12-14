// #79: the owner behind a lead. Names come from free sources only (the
// business's own pages and schema.org markup, or the Google profile field the
// maps scraper returns), found by fixed rules: no model, no guessing. Owner
// cell numbers come from a person's manual lookup; nothing here searches
// people-search sites or calls anyone.
import type { Queryable } from './db';
import { many, one, tx } from './db';
import type { Ctx } from './context';
import { internal, requireRole } from './authz';
import { audit } from './audit';
import { conflict, invalid, notFound } from './errors';
import { formatPhone, normalizePhone, visibleText, type Page } from './lie-model';

// ── Owner name ──────────────────────────────────────────────────────────
export type OwnerAttribution = 'site_schema' | 'site_text' | 'google_profile';
export interface OwnerFound {
  name: string; role: string; attribution: OwnerAttribution; source_url: string;
  confidence: 'high' | 'medium' | 'low'; evidence: string; others?: string[];
}

const WORD = "[A-Z][a-z]+(?:['’-][A-Z]?[a-z]+)?";
const NAME = `(${WORD}(?:\\s+(?:[A-Z]\\.|${WORD})){1,2})`;
// Only roles that mean the person owns the business. "President" is left out:
// on a small business page it is as often a hired executive.
const ROLE = '(co-?founder|founder|co-?owner|owner(?:\\s*(?:/|and|&)\\s*operator)?|proprietor)';
/** Words before a role that make it a staff title, not the owner
 *  ("Product Owner", "Account Owner", "Vice President"). */
const STAFF_TITLE = /\b(product|account|project|process|business|content|data|system|systems|service|services|vice|vp|assistant|associate|deputy|regional|area|district|division|branch|sales|marketing|program|club|board|chapter|franchise)\b/i;
// Words that start capitalised but are not part of a person's name.
const NOT_NAME = new Set(['our', 'the', 'team', 'family', 'owned', 'operated', 'locally', 'local', 'company', 'llc', 'inc', 'co', 'services', 'service',
  'about', 'meet', 'contact', 'call', 'home', 'welcome', 'veteran', 'woman', 'women', 'black', 'small', 'business', 'licensed', 'insured', 'and', 'by', 'us',
  'owner', 'founder', 'president', 'proprietor', 'operator', 'manager', 'staff', 'crew', 'shop', 'studio', 'salon', 'barbers', 'barber', 'plumbing', 'hvac',
  'roofing', 'cleaning', 'detailing', 'landscaping', 'electric', 'electrical', 'construction', 'auto', 'repair', 'mobile', 'pro', 'pros', 'professional']);

function cleanRole(r: string) {
  const x = r.toLowerCase().replace(/\s+/g, ' ');
  return /operator/.test(x) ? 'owner/operator' : x.replace(/^co ?-?founder$/, 'co-founder');
}

/** A real-looking person name, not words from the business name or a slogan. */
export function plausibleName(name: string, businessName = ''): boolean {
  const words = name.trim().split(/\s+/);
  if (words.length < 2 || words.length > 3) return false;
  if (/^[A-Z]\.$/.test(words[words.length - 1])) return false;
  const biz = new Set(businessName.toLowerCase().split(/[^a-z']+/).filter(Boolean));
  if (words.some((w) => NOT_NAME.has(w.toLowerCase().replace(/[^a-z]/g, '')))) return false;
  if (words.filter((w) => biz.has(w.toLowerCase())).length >= 2) return false;
  return true;
}

function jsonLdObjects(html: string): unknown[] {
  const out: unknown[] = [];
  for (const m of html.matchAll(/<script[^>]+type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { out.push(JSON.parse(m[1].trim())); } catch { /* broken markup: ignore */ }
  }
  const flat: unknown[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 6 || v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) { v.forEach((x) => walk(x, depth + 1)); return; }
    flat.push(v);
    for (const x of Object.values(v as Record<string, unknown>)) walk(x, depth + 1);
  };
  out.forEach((v) => walk(v, 0));
  return flat;
}

const personName = (v: unknown): string | null => {
  if (typeof v === 'string') return v.trim() || null;
  if (!v || typeof v !== 'object') return null;
  // A founder marked as a company (Organization, LocalBusiness, …) is not a person.
  const t = (v as { '@type'?: unknown })['@type'];
  const types = (Array.isArray(t) ? t : t === undefined ? [] : [t]).map((x) => String(x).toLowerCase());
  if (types.length && !types.includes('person')) return null;
  return typeof (v as { name?: unknown }).name === 'string' ? ((v as { name: string }).name).trim() || null : null;
};

/** An owner job title: an owner role with no staff-title word in it. */
export function ownerTitle(title: string): string | null {
  const r = new RegExp(`\\b${ROLE}\\b`, 'i').exec(title);
  return r && !STAFF_TITLE.test(title) ? r[1] : null;
}

/** schema.org Person/Organization markup: a person `founder`, or a Person
 *  (also as an `employee`) whose jobTitle is an owner role. Every match on the
 *  page is returned, so the caller can see when the markup names different people. */
export function ownersFromSchema(page: Page, businessName = ''): OwnerFound[] {
  if (!page.html) return [];
  const url = page.finalUrl ?? page.url;
  const found: OwnerFound[] = [];
  const add = (f: OwnerFound) => { if (!found.some((x) => x.name === f.name)) found.push(f); };
  for (const o of jsonLdObjects(page.html) as Array<Record<string, unknown>>) {
    const founders = Array.isArray(o.founder) ? o.founder : o.founder ? [o.founder] : [];
    for (const f of founders) {
      const n = personName(f);
      if (n && plausibleName(n, businessName)) add({ name: n, role: 'founder', attribution: 'site_schema', source_url: url, confidence: 'high', evidence: 'schema.org founder' });
    }
    const types = (Array.isArray(o['@type']) ? o['@type'] : [o['@type']]).map((x) => String(x ?? '').toLowerCase());
    const title = typeof o.jobTitle === 'string' ? o.jobTitle : '';
    const role = ownerTitle(title);
    if (types.includes('person') && role) {
      const n = personName(o);
      if (n && plausibleName(n, businessName)) add({ name: n, role: cleanRole(role), attribution: 'site_schema', source_url: url, confidence: 'high', evidence: `schema.org Person, jobTitle "${title.slice(0, 60)}"` });
    }
  }
  return found;
}
/** The first owner the page's markup names, or null. */
export function ownerFromSchema(page: Page, businessName = ''): OwnerFound | null {
  return ownersFromSchema(page, businessName)[0] ?? null;
}

/** Plain-text rules on visible page text ("owned and operated by …",
 *  "Maria Lopez, owner", "Founder: …", "… is the owner"). */
export function ownerFromText(page: Page, businessName = ''): Array<OwnerFound> {
  if (!page.html) return [];
  const url = page.finalUrl ?? page.url;
  const text = visibleText(page.html);
  const found: OwnerFound[] = [];
  const rules: Array<{ re: RegExp; name: number; role: number | string }> = [
    { re: new RegExp(`\\b[Oo]wned\\s+(?:and|&)\\s+operated\\s+by\\s+${NAME}`, 'g'), name: 1, role: 'owner' },
    { re: new RegExp(`\\b${NAME}\\s*(?:,|–|—|-|\\||\\()\\s*(?:the\\s+|our\\s+)?${caseless(ROLE)}\\b`, 'g'), name: 1, role: 2 },
    { re: new RegExp(`\\b${NAME}\\s+is\\s+(?:the|our)\\s+(?:proud\\s+)?${caseless(ROLE)}\\b`, 'g'), name: 1, role: 2 },
    { re: new RegExp(`\\b${caseless(ROLE)}\\s*(?::|–|—|-)\\s*${NAME}`, 'g'), name: 2, role: 1 },
  ];
  for (const rule of rules) {
    for (const m of text.matchAll(rule.re)) {
      // "Meet Ana Ruiz" → "Ana Ruiz": leading words that are not names are dropped.
      const words = m[rule.name].trim().split(/\s+/);
      while (words.length > 2 && NOT_NAME.has(words[0].toLowerCase())) words.shift();
      const name = words.join(' ');
      if (!plausibleName(name, businessName)) continue;
      const role = typeof rule.role === 'number' ? cleanRole(m[rule.role]) : rule.role;
      if (found.some((f) => f.name === name)) continue;
      const at = m.index ?? 0;
      // "Account Owner: …" is a staff title. (After a name, the rules need the
      // role right after the comma, so "Jane Doe, Product Owner" never matches.)
      const before = text.slice(Math.max(0, at - 30), at).split(/\s+/).filter(Boolean).pop() ?? '';
      if (rule.role === 1 && STAFF_TITLE.test(before)) continue;
      found.push({ name, role, attribution: 'site_text', source_url: url, confidence: 'medium', evidence: `“${text.slice(Math.max(0, at - 20), at + m[0].length + 20).trim()}”`.slice(0, 200) });
    }
  }
  return found;
}

/** ROLE with a case-insensitive first letter, so NAME can stay case-sensitive. */
function caseless(re: string) {
  return re.replace(/\b(co|founder|owner|operator|proprietor|and)\b/g, (w) => `[${w[0].toUpperCase()}${w[0]}]${w.slice(1)}`);
}

/** The owner a business's own pages name, or null. Schema markup first, then
 *  text. When pages name different people, confidence drops to low and the
 *  others are listed: the caller sees all of them, nothing is picked silently. */
export function extractOwner(pages: Page[], businessName = ''): OwnerFound | null {
  const ok = pages.filter((p) => p.outcome === 'ok' && p.html);
  const pick = (all: OwnerFound[]) => {
    if (!all.length) return null;
    const names = [...new Set(all.map((f) => f.name))];
    return names.length === 1 ? all[0] : { ...all[0], confidence: 'low' as const, others: names.slice(1, 4) };
  };
  return pick(ok.flatMap((p) => ownersFromSchema(p, businessName))) ?? pick(ok.flatMap((p) => ownerFromText(p, businessName)));
}

/** The Google profile "owner" field (maps scraper). Often just the business
 *  name, which is ignored. Always unverified. */
export function ownerFromGoogleProfile(raw: string | null | undefined, businessName: string, sourceUrl: string | null): OwnerFound | null {
  const n = raw?.trim();
  if (!n || !sourceUrl || !plausibleName(n, businessName)) return null;
  return { name: n, role: 'Google profile owner, unverified', attribution: 'google_profile', source_url: sourceUrl, confidence: 'low', evidence: 'Google Business Profile owner field' };
}

/** Phone numbers on the business's own pages other than the numbers already
 *  known (tel: links and visible text), labelled with the page they came from. */
export function extraPhones(pages: Page[], known: Array<string | null | undefined>): Array<{ phone: string; source: 'website' | 'facebook'; source_url: string; label: string }> {
  const skip = new Set(known.map((k) => normalizePhone(k)).filter(Boolean) as string[]);
  const out: Array<{ phone: string; source: 'website' | 'facebook'; source_url: string; label: string }> = [];
  for (const p of pages.filter((x) => x.outcome === 'ok' && x.html)) {
    const url = p.finalUrl ?? p.url;
    const source = /(^|\.)facebook\.com$/i.test(safeHost(url)) ? 'facebook' : 'website';
    const raw = [...p.html!.matchAll(/href\s*=\s*["']tel:([^"']+)["']/gi)].map((m) => decodeURIComponent(m[1]))
      .concat([...visibleText(p.html!).matchAll(/(?:\+?1[\s.-]?)?\(?[2-9]\d{2}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g)].map((m) => m[0]));
    for (const r of raw) {
      const n = normalizePhone(r);
      if (!n || !/^\+1[2-9]\d{2}[2-9]\d{6}$/.test(n) || skip.has(n) || out.some((o) => o.phone === n)) continue;
      out.push({ phone: n, source, source_url: url, label: `Listed on ${source === 'facebook' ? 'Facebook page' : 'website'}` });
      if (out.length >= 5) return out;
    }
  }
  return out;
}
const safeHost = (u: string) => { try { return new URL(u).hostname; } catch { return ''; } };

/** TruePeopleSearch's public search URL for a name and place. Opened by a
 *  person in a new tab; never fetched by the server. */
export function truePeopleSearchUrl(name: string, city: string | null, state: string | null): string | null {
  const n = name.trim();
  if (!n || !state) return null;
  const where = [city?.trim(), state.trim()].filter(Boolean).join(', ');
  return `https://www.truepeoplesearch.com/results?name=${encodeURIComponent(n)}&citystatezip=${encodeURIComponent(where)}`;
}

// ── Saving what research found ──────────────────────────────────────────
/** Stores the found owner unless a person entered or confirmed one, or a
 *  stronger source already named someone (schema > page text > Google profile).
 *  A new read of the site always replaces an older read of it. */
export async function saveFoundOwner(q: Queryable, businessId: string, f: OwnerFound, now: Date) {
  await q.query(
    `update ops.lie_businesses set owner_contact=$2, updated_at=now()
      where id=$1 and (owner_contact is null
        or (owner_contact->>'attribution' not in ('published', 'owner_confirmed', 'manual')
            and ((case owner_contact->>'attribution' when 'site_schema' then 3 when 'site_text' then 2 when 'google_profile' then 1 else 0 end) <= $3
                 -- a fresh read of the site replaces what an older read of it found
                 or ($3 >= 2 and owner_contact->>'attribution' in ('site_schema', 'site_text')))))`,
    [businessId, JSON.stringify({ ...f, found_at: now.toISOString() }), OWNER_RANK[f.attribution]]);
}
const OWNER_RANK: Record<OwnerAttribution, number> = { site_schema: 3, site_text: 2, google_profile: 1 };

/** The site was read again and no longer names anyone: a name that came
 *  from the site is cleared, so a stale name is not shown. Names a person
 *  entered or confirmed, and the Google profile field, stay. */
export async function clearSiteOwner(q: Queryable, businessId: string) {
  await q.query(`update ops.lie_businesses set owner_contact=null, updated_at=now() where id=$1 and owner_contact->>'attribution' in ('site_schema', 'site_text')`, [businessId]);
}

export async function saveFoundPhones(q: Queryable, orgId: string, businessId: string, list: ReturnType<typeof extraPhones>) {
  for (const p of list) {
    await q.query(
      `insert into ops.lie_owner_phones (organization_id, business_id, phone_e164, kind, source, source_url, label, dnc, dnc_source)
       select $1,$2,$3,'listed',$4,$5,$6, exists(select 1 from ops.lie_dnc_numbers d where d.organization_id=$1 and d.phone_e164=$3),
              case when exists(select 1 from ops.lie_dnc_numbers d where d.organization_id=$1 and d.phone_e164=$3) then 'registry' end
       on conflict (organization_id, business_id, phone_e164) do nothing`,
      [orgId, businessId, p.phone, p.source, p.source_url.slice(0, 2000), p.label]);
  }
}

// ── Owner numbers (manual) ──────────────────────────────────────────────
export interface OwnerPhone {
  id: string; phone_e164: string; phone_display: string; kind: 'owner_cell' | 'listed'; source: string; source_url: string | null; label: string | null;
  status: 'unconfirmed' | 'confirmed' | 'bad'; bad_reason: string | null; status_at: Date | null; dnc: boolean; dnc_source: string | null;
  dnc_override_reason: string | null; added_by: string | null; added_by_name: string | null; created_at: Date; callable: boolean; blocked_reason: string | null;
}

export function callable(p: { status: string; dnc: boolean; dnc_override_reason: string | null; kind: string }): { callable: boolean; blocked_reason: string | null } {
  if (p.status === 'bad') return { callable: false, blocked_reason: 'bad_number' };
  // Any number on the list is blocked, whether pasted or found on the site:
  // a number the business lists may still be a personal cell.
  if (p.dnc && !p.dnc_override_reason) return { callable: false, blocked_reason: 'dnc' };
  return { callable: true, blocked_reason: null };
}

export async function listOwnerPhones(q: Queryable, orgId: string, businessId: string): Promise<OwnerPhone[]> {
  const rows = await many<Omit<OwnerPhone, 'phone_display' | 'callable' | 'blocked_reason'>>(q,
    `select p.id, p.phone_e164, p.kind, p.source, p.source_url, p.label, p.status, p.bad_reason, p.status_at, p.dnc, p.dnc_source, p.dnc_override_reason, p.added_by,
            coalesce(m.display_name, 'Team member') as added_by_name, p.created_at
       from ops.lie_owner_phones p left join ops.memberships m on m.id=p.added_by
      where p.organization_id=$1 and p.business_id=$2 order by (p.kind='owner_cell') desc, p.created_at`, [orgId, businessId]);
  return rows.map((r) => ({ ...r, phone_display: formatPhone(r.phone_e164), ...callable(r) }));
}

async function businessOf(q: Queryable, orgId: string, opportunityId: string) {
  const b = await one<{ business_id: string }>(q, `select business_id from ops.lie_opportunities where id=$1 and organization_id=$2`, [opportunityId, orgId]);
  if (!b) throw notFound('opportunity');
  return b.business_id;
}

/** A person adds an owner cell number they found by hand. Always starts
 *  unconfirmed and is checked against the imported Do Not Call numbers. */
export async function addOwnerCell(ctx: Ctx, opportunityId: string, i: { phone: string; note?: string | null }) {
  const m = internal(ctx);
  const phone = normalizePhone(i.phone);
  if (!phone || !/^\+1[2-9]\d{2}[2-9]\d{6}$/.test(phone)) throw invalid('Enter a 10-digit US phone number.');
  return tx(ctx.db, async (c) => {
    const businessId = await businessOf(c, m.organizationId, opportunityId);
    const dnc = Boolean(await one(c, `select 1 from ops.lie_dnc_numbers where organization_id=$1 and phone_e164=$2`, [m.organizationId, phone]));
    // A number already found on the site becomes an owner cell (it keeps its
    // source link and any Do Not Call mark); an owner cell twice is refused.
    const row = await one<{ id: string; inserted: boolean; dnc: boolean }>(c,
      `insert into ops.lie_owner_phones as p (organization_id, business_id, phone_e164, kind, source, label, dnc, dnc_source, added_by)
       values ($1,$2,$3,'owner_cell','manual',$4,$5,$6,$7)
       on conflict (organization_id, business_id, phone_e164) do update
         set kind='owner_cell', label=excluded.label, added_by=coalesce(p.added_by, excluded.added_by),
             dnc = p.dnc or excluded.dnc, dnc_source = coalesce(p.dnc_source, excluded.dnc_source), updated_at=now()
         where p.kind='listed'
       returning id, (xmax = 0) as inserted, dnc`,
      [m.organizationId, businessId, phone, i.note?.trim().slice(0, 120) || 'Owner cell (manual lookup)', dnc, dnc ? 'registry' : null, m.id]);
    if (!row) throw conflict('duplicate', 'That number is already on this lead as an owner cell.');
    await audit(c, ctx, { action: 'lie.owner_phone_add', subjectType: 'lie_business', subjectId: businessId, outcome: 'succeeded', metadata: { owner_phone_id: row.id, dnc: row.dnc, from_listed: !row.inserted } });
    return { id: row.id, dnc: row.dnc, fromListed: !row.inserted };
  });
}

export type PhoneResult = 'reached_owner' | 'wrong_person' | 'disconnected' | 'unconfirmed';
const RESULT: Record<PhoneResult, { status: 'confirmed' | 'bad' | 'unconfirmed'; reason: string | null }> = {
  reached_owner: { status: 'confirmed', reason: null }, wrong_person: { status: 'bad', reason: 'wrong_person' },
  disconnected: { status: 'bad', reason: 'disconnected' }, unconfirmed: { status: 'unconfirmed', reason: null },
};

/** Records what a call proved about a number, inside the caller's transaction. */
export async function applyPhoneResult(q: Queryable, ctx: Ctx, orgId: string, membershipId: string, businessId: string, phoneId: string, result: PhoneResult) {
  const r = RESULT[result];
  if (!r) throw invalid('Unknown result.');
  const p = await one<{ id: string; status: string }>(q, `select id, status from ops.lie_owner_phones where id=$1 and organization_id=$2 and business_id=$3 for update`, [phoneId, orgId, businessId]);
  if (!p) throw notFound('owner phone');
  await q.query(`update ops.lie_owner_phones set status=$2, bad_reason=$3, status_by=$4, status_at=now(), updated_at=now() where id=$1`, [phoneId, r.status, r.reason, membershipId]);
  await audit(q, ctx, { action: 'lie.owner_phone_status', subjectType: 'lie_business', subjectId: businessId, outcome: 'succeeded', metadata: { owner_phone_id: phoneId, from: p.status, to: r.status, reason: r.reason } });
}

export async function setPhoneStatus(ctx: Ctx, opportunityId: string, phoneId: string, result: PhoneResult) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const businessId = await businessOf(c, m.organizationId, opportunityId);
    await applyPhoneResult(c, ctx, m.organizationId, m.id, businessId, phoneId, result);
    return { ok: true };
  });
}

/** Owner only: call a Do-Not-Call personal cell anyway, with a reason (for
 *  example, the owner gave written permission). Audited. */
export async function overrideDnc(ctx: Ctx, opportunityId: string, phoneId: string, reason: string | null) {
  const m = internal(ctx);
  requireRole(ctx, 'owner');
  const why = reason?.trim() ?? '';
  if (reason !== null && why.length < 3) throw invalid('Say why calling this number is allowed.');
  return tx(ctx.db, async (c) => {
    const businessId = await businessOf(c, m.organizationId, opportunityId);
    const p = await one<{ id: string; dnc: boolean }>(c, `select id, dnc from ops.lie_owner_phones where id=$1 and organization_id=$2 and business_id=$3 for update`, [phoneId, m.organizationId, businessId]);
    if (!p) throw notFound('owner phone');
    if (!p.dnc) throw conflict('not_dnc', 'That number is not on the Do Not Call list.');
    await c.query(`update ops.lie_owner_phones set dnc_override_reason=$2, dnc_override_by=$3, dnc_override_at=case when $2::text is null then null else now() end, updated_at=now() where id=$1`,
      [phoneId, reason === null ? null : why.slice(0, 500), reason === null ? null : m.id]);
    await audit(c, ctx, { action: reason === null ? 'lie.dnc_override_removed' : 'lie.dnc_override', subjectType: 'lie_business', subjectId: businessId, outcome: 'succeeded', metadata: { owner_phone_id: phoneId } });
    return { ok: true };
  });
}

/** Refuses an outcome for a number that is bad, or a Do-Not-Call personal
 *  cell without an owner override. Runs inside the outcome transaction. */
export async function assertDialable(q: Queryable, orgId: string, businessId: string, dialed: string | null | undefined, phoneId: string | null | undefined) {
  const n = normalizePhone(dialed);
  const rows = await many<{ id: string; status: string; dnc: boolean; dnc_override_reason: string | null; kind: string }>(q,
    `select id, status, dnc, dnc_override_reason, kind from ops.lie_owner_phones where organization_id=$1 and business_id=$2 and (id=$3 or phone_e164=$4)`,
    [orgId, businessId, phoneId ?? null, n]);
  if (phoneId && !rows.some((r) => r.id === phoneId)) throw notFound('owner phone');
  for (const r of rows) {
    const c = callable(r);
    if (c.blocked_reason === 'dnc') throw conflict('dnc_blocked', 'This number is on the Do Not Call list. Only the owner can allow it, with a reason.');
    if (c.blocked_reason === 'bad_number') throw conflict('number_bad', 'This number was marked wrong or disconnected. Use another number.');
  }
}

// ── National Do Not Call Registry import ────────────────────────────────
/** Parses a registry area-code download: one number per line, as 10 digits
 *  or as "area code,number". Anything else is counted as rejected. */
export function parseDncFile(text: string): { numbers: string[]; rows: number; rejected: number } {
  const set = new Set<string>();
  let rows = 0;
  let rejected = 0;
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    rows++;
    const digits = t.replace(/[^\d,]/g, '').split(',').filter(Boolean).join('');
    const n = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
    if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(n)) { if (!/[a-z]/i.test(t)) rejected++; else rows--; continue; }
    set.add(`+1${n}`);
  }
  return { numbers: [...set], rows, rejected };
}

/** Owner only. Imports registry numbers in batches, then flags matching
 *  owner and listed numbers. A big file is sent in chunks under one import
 *  id; each chunk replaces older imports' numbers for its area codes. */
export async function importDnc(ctx: Ctx, i: { fileName?: string | null; csv: string; importId?: string | null }) {
  const m = internal(ctx);
  requireRole(ctx, 'owner');
  const parsed = parseDncFile(i.csv);
  if (!parsed.numbers.length && !i.importId) throw invalid('No phone numbers found. Upload the area-code file from the Do Not Call Registry.');
  const areas = [...new Set(parsed.numbers.map((n) => n.slice(2, 5)))].sort();
  return tx(ctx.db, async (c) => {
    let impId = i.importId ?? null;
    if (impId) {
      const prev = await one<{ id: string }>(c, `select id from ops.lie_dnc_imports where id=$1 and organization_id=$2 for update`, [impId, m.organizationId]);
      if (!prev) throw notFound('import');
      await c.query(`update ops.lie_dnc_imports set area_codes=(select array(select distinct unnest(area_codes || $2::text[]) order by 1)), rows_read=rows_read+$3, rejected=rejected+$4 where id=$1`,
        [impId, areas, parsed.rows, parsed.rejected]);
    } else {
      impId = (await one<{ id: string }>(c, `insert into ops.lie_dnc_imports (organization_id, file_name, area_codes, rows_read, rejected, imported_by) values ($1,$2,$3,$4,$5,$6) returning id`,
        [m.organizationId, i.fileName?.slice(0, 200) ?? null, areas, parsed.rows, parsed.rejected, m.id]))!.id;
    }
    await c.query(`delete from ops.lie_dnc_numbers where organization_id=$1 and area_code = any($2) and import_id <> $3`, [m.organizationId, areas, impId]);
    for (let k = 0; k < parsed.numbers.length; k += 5000) {
      await c.query(`insert into ops.lie_dnc_numbers (organization_id, phone_e164, area_code, import_id) select $1, n, substr(n, 3, 3), $2 from unnest($3::text[]) as n
                     on conflict (organization_id, phone_e164) do update set import_id=excluded.import_id`, [m.organizationId, impId, parsed.numbers.slice(k, k + 5000)]);
    }
    const total = (await one<{ n: number }>(c, `update ops.lie_dnc_imports set numbers=(select count(*)::int from ops.lie_dnc_numbers where import_id=$1) where id=$1 returning numbers as n`, [impId]))!.n;
    // Refresh registry flags for numbers in these area codes; manual flags stay.
    const flagged = await c.query(
      `update ops.lie_owner_phones p set dnc = exists(select 1 from ops.lie_dnc_numbers d where d.organization_id=p.organization_id and d.phone_e164=p.phone_e164),
              dnc_source = case when exists(select 1 from ops.lie_dnc_numbers d where d.organization_id=p.organization_id and d.phone_e164=p.phone_e164) then 'registry' end, updated_at=now()
        where p.organization_id=$1 and substr(p.phone_e164, 3, 3) = any($2) and coalesce(p.dnc_source, 'registry') = 'registry'
        returning p.dnc`, [m.organizationId, areas]);
    await audit(c, ctx, { action: 'lie.dnc_import', subjectType: 'lie_dnc_import', subjectId: impId, outcome: 'succeeded', metadata: { area_codes: areas, numbers: parsed.numbers.length, rejected: parsed.rejected, chunk: Boolean(i.importId) } });
    return { id: impId, areaCodes: areas, numbers: total, chunkNumbers: parsed.numbers.length, rows: parsed.rows, rejected: parsed.rejected, flagged: flagged.rows.filter((r: { dnc: boolean }) => r.dnc).length };
  });
}

export async function dncStatus(ctx: Ctx) {
  const m = internal(ctx);
  const imports = await many(ctx.db, `select id, file_name, area_codes, rows_read, numbers, rejected, created_at from ops.lie_dnc_imports where organization_id=$1 order by created_at desc limit 20`, [m.organizationId]);
  const areas = await many(ctx.db, `select area_code, count(*)::int as numbers from ops.lie_dnc_numbers where organization_id=$1 group by area_code order by area_code`, [m.organizationId]);
  return { imports, areas };
}

/** Owner or manager: mark a number Do Not Call by hand (or clear a manual mark). */
export async function markDnc(ctx: Ctx, opportunityId: string, phoneId: string, on: boolean) {
  const m = internal(ctx);
  requireRole(ctx, 'owner', 'manager');
  return tx(ctx.db, async (c) => {
    const businessId = await businessOf(c, m.organizationId, opportunityId);
    const p = await one<{ dnc_source: string | null }>(c, `select dnc_source from ops.lie_owner_phones where id=$1 and organization_id=$2 and business_id=$3 for update`, [phoneId, m.organizationId, businessId]);
    if (!p) throw notFound('owner phone');
    if (!on && p.dnc_source === 'registry') throw conflict('registry_dnc', 'This number is on the registry list; only an owner override with a reason allows calling it.');
    await c.query(`update ops.lie_owner_phones set dnc=$2, dnc_source=$3, dnc_override_reason=null, dnc_override_by=null, dnc_override_at=null, updated_at=now() where id=$1`, [phoneId, on, on ? 'manual' : null]);
    await audit(c, ctx, { action: on ? 'lie.dnc_mark' : 'lie.dnc_unmark', subjectType: 'lie_business', subjectId: businessId, outcome: 'succeeded', metadata: { owner_phone_id: phoneId } });
    return { ok: true };
  });
}

// ── What screens show ───────────────────────────────────────────────────
const SOURCE_LABEL: Record<string, string> = {
  site_schema: 'Business website (schema.org markup)', site_text: 'Business website', google_profile: 'Google profile owner, unverified',
  published: 'Published by the business', owner_confirmed: 'Confirmed by the owner on a call', manual: 'Added by a team member',
};
export interface OwnerView {
  known: boolean; label: string; name: string | null; role: string | null; source: string | null; sourceLabel: string | null; source_url: string | null;
  confidence: 'high' | 'medium' | 'low' | null; evidence: string | null; others: string[]; lookupUrl: string | null;
}
/** The owner as every screen shows it. Never blank: "Owner unknown" when
 *  nothing was found, and nothing is ever guessed. */
export function ownerView(oc: Record<string, unknown> | null | undefined, city: string | null, state: string | null): OwnerView {
  const name = typeof oc?.name === 'string' && oc.name.trim() ? oc.name.trim() : null;
  if (!name) return { known: false, label: 'Owner unknown', name: null, role: null, source: null, sourceLabel: null, source_url: null, confidence: null, evidence: null, others: [], lookupUrl: null };
  const source = typeof oc?.attribution === 'string' ? oc.attribution : null;
  const role = typeof oc?.role === 'string' ? oc.role : null;
  return {
    known: true, label: `${name}${role ? `, ${role}` : ''}`, name, role, source, sourceLabel: source ? SOURCE_LABEL[source] ?? source : null,
    source_url: typeof oc?.source_url === 'string' && /^https?:\/\//.test(oc.source_url) ? oc.source_url : null,
    confidence: oc?.confidence === 'high' || oc?.confidence === 'medium' || oc?.confidence === 'low' ? oc.confidence : source === 'owner_confirmed' || source === 'published' ? 'high' : null,
    evidence: typeof oc?.evidence === 'string' ? oc.evidence : null, others: Array.isArray(oc?.others) ? (oc!.others as unknown[]).filter((x): x is string => typeof x === 'string') : [],
    lookupUrl: truePeopleSearchUrl(name, city, state),
  };
}
