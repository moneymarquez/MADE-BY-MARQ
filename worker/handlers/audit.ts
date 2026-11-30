import { QUESTIONS, QUESTION_KEYS, BUSINESS_NAME_KEY } from '../lib/questions';
import { generateDiagnosis } from '../lib/analysis';
import { clean, headers, json, pgGet, pgInsert, pgPatch, sendEmail, UUID_RE, type Env } from '../lib/supabase';

// The audit endpoints.
//
// Every route here is UNAUTHENTICATED by design — the caller is a local
// business owner who has never heard of this site before today and has no
// account. Two consequences shape the code:
//
//   1. Nothing is trusted. Answer keys are filtered against the question
//      set, every string is length-capped, and the questions themselves
//      come from the server (never the request) so the prompt can't be
//      rewritten by a caller.
//   2. Cost is an attack surface. The Claude call runs once per session;
//      a resubmitted session returns the stored result rather than paying
//      again.

/** Sanitises a submitted answer map down to keys we actually asked about. */
function pickAnswers(raw: unknown, requireValue: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries((raw ?? {}) as Record<string, unknown>)) {
    if (!QUESTION_KEYS.has(k)) continue;
    const value = clean(v);
    if (requireValue && !value) continue;
    out[k] = value;
  }
  return out;
}

function pickConfidence(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries((raw ?? {}) as Record<string, unknown>)) {
    if (QUESTION_KEYS.has(k) && (v === 'confirmed' || v === 'estimated')) out[k] = v;
  }
  return out;
}

function pickContact(raw: unknown): { name: string; email: string; phone: string } {
  const c = (raw ?? {}) as Record<string, unknown>;
  return { name: clean(c.name, 200), email: clean(c.email, 320), phone: clean(c.phone, 50) };
}

// ── GET /api/audit/questions ──────────────────────────────────────────────
export function auditQuestions(): Response {
  return json({ questions: QUESTIONS });
}

// ── POST /api/audit/autosave ──────────────────────────────────────────────
// Per-field autosave keyed by an opaque session token. The first call has no
// token and mints one; every later call passes it back. Upserts the whole
// answer map rather than diffing — the payload is small, and a partial write
// racing a page reload is a worse failure than a few extra bytes.
export async function auditAutosave(request: Request, env: Env): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid request body.' }, 400);
  }

  const payload = {
    answers: pickAnswers(body.answers, false),
    answer_confidence: pickConfidence(body.confidence),
    contact: pickContact(body.contact),
    step: Number.isFinite(body.step) ? Math.max(0, Math.min(200, Number(body.step))) : 0,
    updated_at: new Date().toISOString(),
  };

  const token = typeof body.sessionToken === 'string' && UUID_RE.test(body.sessionToken) ? body.sessionToken : null;

  if (token) {
    const res = await fetch(`${env.SUPABASE_URL}/rest/v1/audit_sessions?session_token=eq.${token}&select=id`, {
      method: 'PATCH',
      headers: { ...headers(env), Prefer: 'return=representation' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      const rows = (await res.json()) as unknown[];
      // A token matching nothing (stale localStorage against a fresh DB)
      // falls through to minting a new session rather than erroring.
      if (rows.length > 0) return json({ ok: true, sessionToken: token });
    }
  }

  const { rows } = await pgInsert<{ session_token: string }>(env, 'audit_sessions', payload);
  if (!rows?.[0]) return json({ error: 'Could not save your progress.' }, 500);
  return json({ ok: true, sessionToken: rows[0].session_token });
}

// ── GET /api/audit/resume?session=<token> ─────────────────────────────────
export async function auditResume(request: Request, env: Env): Promise<Response> {
  const token = new URL(request.url).searchParams.get('session');
  if (!token || !UUID_RE.test(token)) return json({ error: 'Not found.' }, 404);

  const rows = await pgGet<Record<string, unknown>>(
    env,
    `audit_sessions?session_token=eq.${token}&select=answers,answer_confidence,contact,step,submitted_audit_id`,
  );
  if (!rows) return json({ error: 'Could not load your progress.' }, 500);
  if (!rows[0]) return json({ error: 'Not found.' }, 404);
  return json(rows[0]);
}

// ── POST /api/audit/submit ────────────────────────────────────────────────
/** Short, human-quotable reference. Ambiguous characters (0/O, 1/I) are
 *  excluded so it survives being read aloud on the call it exists to book. */
function makeAuditRef(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let out = '';
  for (const b of crypto.getRandomValues(new Uint8Array(5))) out += alphabet[b % alphabet.length];
  return `MBM-${out}`;
}

const FALLBACK_DIAGNOSIS =
  "Thanks — I've got your answers. I'm reading through them personally rather than sending you an automated " +
  "summary. Pick a time below and I'll walk you through what I'm seeing.";

export async function auditSubmit(request: Request, env: Env): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid request body.' }, 400);
  }

  const answers = pickAnswers(body.answers, true);
  const confidence = pickConfidence(body.confidence);
  const contact = pickContact(body.contact);

  // Require something to actually analyse. Someone who skipped everything
  // gets a clear message rather than a diagnosis hallucinated from nothing.
  if (Object.keys(answers).length < 3) {
    return json({ error: 'Answer a few more questions and we can take a real look.' }, 400);
  }

  const businessName = answers[BUSINESS_NAME_KEY] || contact.name || 'Unnamed business';
  const token = typeof body.sessionToken === 'string' && UUID_RE.test(body.sessionToken) ? body.sessionToken : null;

  // Idempotency: a double-tapped button, or a retry after a flaky
  // connection, must not create a second lead or pay for a second Claude
  // call. If this session already produced an audit, return it.
  if (token) {
    const prior = await pgGet<{ audits: { id: string; audit_ref: string; public_diagnosis: string } | null }>(
      env,
      `audit_sessions?session_token=eq.${token}&submitted_audit_id=not.is.null` +
        '&select=audits!audit_sessions_submitted_audit_id_fkey(id,audit_ref,public_diagnosis)',
    );
    const existing = prior?.[0]?.audits;
    if (existing?.id) {
      return json({
        audit_id: existing.id,
        audit_ref: existing.audit_ref,
        diagnosis_text: existing.public_diagnosis,
        diagnosis_pre: existing.public_diagnosis,
        diagnosis_core: '',
        diagnosis_post: '',
        booking_url: '/results',
      });
    }
  }

  const { rows: leadRows } = await pgInsert<{ id: string }>(env, 'leads', {
    business_name: businessName,
    contact_name: contact.name || null,
    contact_email: contact.email || null,
    contact_phone: contact.phone || null,
    status: 'new',
  });
  if (!leadRows?.[0]) return json({ error: 'Could not save your answers — try again in a moment.' }, 500);
  const lead = leadRows[0];

  // The analysis runs before the audit row is written so the diagnosis
  // lands in the same insert. A Claude failure must never lose the lead, so
  // it degrades to a holding message — the saved lead is the part that
  // actually matters commercially.
  let diagnosis = { text: '', pre: '', core: '', post: '' };
  if (env.ANTHROPIC_API_KEY) {
    try {
      diagnosis = await generateDiagnosis(env.ANTHROPIC_API_KEY, businessName, answers, confidence);
    } catch {
      // Swallowed deliberately — see above.
    }
  }
  if (!diagnosis.text) diagnosis = { text: FALLBACK_DIAGNOSIS, pre: FALLBACK_DIAGNOSIS, core: '', post: '' };

  const auditRef = makeAuditRef();
  const { rows: auditRows } = await pgInsert<{ id: string }>(env, 'audits', {
    lead_id: lead.id,
    answers,
    answer_confidence: confidence,
    public_diagnosis: diagnosis.text,
    audit_ref: auditRef,
  });
  if (!auditRows?.[0]) return json({ error: 'Could not save your answers — try again in a moment.' }, 500);
  const audit = auditRows[0];

  if (token) {
    await pgPatch(env, `audit_sessions?session_token=eq.${token}`, { submitted_audit_id: audit.id });
  }

  // The lead notification is how Cristopher actually finds out. Full answers
  // inline so the inbox is a usable view without opening a dashboard.
  const rows = QUESTIONS.filter((q) => answers[q.key]).map(
    (q) => `<p style="margin:0 0 10px"><strong>${q.prompt}</strong><br/>${answers[q.key]}</p>`,
  );
  await sendEmail(
    env,
    env.NOTIFY_EMAIL || env.RESEND_FROM_EMAIL || '',
    `New audit: ${businessName} (${auditRef})`,
    `<p><strong>${businessName}</strong> — ${contact.name || 'no name'} · ` +
      `${contact.email || 'no email'} · ${contact.phone || 'no phone'}</p>` +
      `<p><em>${diagnosis.text}</em></p><hr/>${rows.join('')}`,
  );

  return json({
    audit_id: audit.id,
    audit_ref: auditRef,
    diagnosis_text: diagnosis.text,
    // Pre-split so the results screen can bold the core phrase without
    // parsing model output in the browser.
    diagnosis_pre: diagnosis.pre,
    diagnosis_core: diagnosis.core,
    diagnosis_post: diagnosis.post,
    booking_url: '/results',
  });
}

// ── GET /api/audit/:id ────────────────────────────────────────────────────
// Retrieve a submission. Narrow on purpose: the answers the visitor gave and
// the diagnosis they already saw — nothing internal, because an audit id is
// effectively a bearer token and this route has no other authentication.
export async function auditGet(env: Env, id: string): Promise<Response> {
  if (!UUID_RE.test(id)) return json({ error: 'Not found.' }, 404);

  const rows = await pgGet<Record<string, unknown>>(
    env,
    `audits?id=eq.${id}&select=id,audit_ref,answers,answer_confidence,public_diagnosis,created_at,leads(business_name,contact_name)`,
  );
  if (!rows) return json({ error: 'Could not load this audit.' }, 500);
  const row = rows[0];
  if (!row) return json({ error: 'Not found.' }, 404);

  const lead = row.leads as { business_name?: string; contact_name?: string } | null;
  return json({
    audit_id: row.id,
    audit_ref: row.audit_ref,
    business_name: lead?.business_name ?? null,
    contact_name: lead?.contact_name ?? null,
    answers: row.answers,
    confidence: row.answer_confidence,
    diagnosis_text: row.public_diagnosis,
    created_at: row.created_at,
  });
}
