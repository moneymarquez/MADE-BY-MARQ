// Deterministic structurer for voice delegation (MB-14.4). Turns a
// transcript into PROPOSED assignments: one per imperative sentence, with
// hints for the assignee, client or project, and due date, plus a
// department. Non-instructions ("The weather was nice") are left out.
// It matches hints against the records the caller may see; it never
// assigns anything by itself (a person reviews every item).

export const DEPARTMENTS = ['design', 'seo', 'marketing', 'backend', 'automation', 'sales', 'operations', 'general'] as const;
export type Department = (typeof DEPARTMENTS)[number];

export interface DirMember { id: string; name: string; email: string; role?: string }
export interface DirAgent { id: string; name: string; roleKey: string; roleTitle: string }
export interface DirClient { id: string; name: string }
export interface DirProject { id: string; name: string; clientId: string; clientName: string; status: string }
export interface Directory { selfId: string; members: DirMember[]; agents: DirAgent[]; clients: DirClient[]; projects: DirProject[] }

export interface RawItem { sourceText: string; title: string; assigneeHint: string | null; clientHint: string | null; dueHint: string | null; department: Department | null }
export interface ProposedItem extends Omit<RawItem, 'department'> {
  position: number;
  department: Department;
  description: string;
  projectId: string | null;
  assignee: { kind: 'membership' | 'agent'; id: string } | null;
  dueAt: string | null;
}

const VERBS = new Set(`add analyze arrange ask audit book build buy call cancel change check clean collect compile confirm connect contact create deliver deploy design draft edit email film finalize finish find fix follow get handle help invoice launch look make map move order organize outline pay phone plan post prepare price print publish pull put reach record remind remove rename reply research reschedule review revise run schedule send set setup share shoot sketch start submit summarize test text track train update upload verify write`.split(' '));
const FILLER = /^(?:(?:ok(?:ay)?|so|um+|uh+|alright|right|also|and|next|then|first|second|third|finally|lastly|please|hey|now)[,\s]+)+/i;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

const DEPT_WORDS: Array<[Department, RegExp]> = [
  ['seo', /\b(seo|keywords?|rankings?|search console|google business|backlinks?|meta (?:title|description)s?|local listing)\b/i],
  ['design', /\b(design|logo|mockups?|brand(?:ing)?|layout|figma|banner|graphics?|colou?rs?|typography|homepage visuals?)\b/i],
  ['automation', /\b(automation|automate|workflow|receptionist|zapier|n8n|chatbot|auto-?reply)\b/i],
  ['marketing', /\b(ads?|campaign|social|instagram|facebook|tiktok|newsletter|content calendar|posts?|copy|blog|marketing|email blast)\b/i],
  ['backend', /\b(hosting|domain|dns|deploy|server|database|api|stripe|shopify|integration|website build|ssl|backup|checkout)\b/i],
  ['sales', /\b(leads?|proposal|quote|follow up|follow-up|prospect|demo|close|pitch|call back)\b/i],
  ['operations', /\b(invoice|payroll|schedule|calendar|contract|onboard|paperwork|timesheet|meeting)\b/i],
];

export function departmentOf(text: string): Department {
  for (const [d, re] of DEPT_WORDS) if (re.test(text)) return d;
  return 'general';
}

const firstWord = (s: string) => (s.trim().split(/\s+/)[0] ?? '').toLowerCase().replace(/[^a-z-]/g, '');
const isAction = (s: string) => VERBS.has(firstWord(s));
const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,;:-]+|[\s,;:.!?-]+$/g, '');
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?;])\s+|\n+|\s+(?:and then|and also|then also)\s+/i)
    .map((s) => tidy(s))
    .filter((s) => s.length > 2);
}

const DUE_RES: RegExp[] = [
  /\b(?:by|before|on|due)?\s*(?:the\s+)?end of (?:the\s+)?(?:day|week|month)\b/i,
  /\b(?:by|before|due)?\s*(?:eod|eow)\b/i,
  /\b(?:by|before|on|due)?\s*(?:today|tonight|tomorrow|this week|next week|this month|next month)\b/i,
  new RegExp(`\\b(?:by|before|on|due|this|next)\\s+(?:this\\s+|next\\s+)?(?:${WEEKDAYS.join('|')})\\b`, 'i'),
  /\bin\s+(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:days?|weeks?)\b/i,
  new RegExp(`\\b(?:by|before|on|due)\\s+(?:${MONTHS.join('|')})\\s+\\d{1,2}(?:st|nd|rd|th)?\\b`, 'i'),
];

/** Pulls a due phrase out of an action clause. */
export function extractDue(action: string): { rest: string; dueHint: string | null } {
  for (const re of DUE_RES) {
    const m = action.match(re);
    if (m) return { rest: tidy(action.replace(m[0], ' ')), dueHint: tidy(m[0]) };
  }
  return { rest: action, dueHint: null };
}

const iso = (d: Date) => `${d.toISOString().slice(0, 10)}T12:00:00.000Z`;
const addDays = (d: Date, n: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + n));

/** Turns a due phrase into a date (noon UTC), or null when it cannot. */
export function resolveDue(hint: string | null, now: Date): string | null {
  if (!hint) return null;
  const h = hint.toLowerCase();
  const today = addDays(now, 0);
  if (/\b(today|tonight|eod|end of (?:the )?day)\b/.test(h)) return iso(today);
  if (/\btomorrow\b/.test(h)) return iso(addDays(today, 1));
  if (/\b(eow|end of (?:the )?week|this week)\b/.test(h)) return iso(addDays(today, (5 - today.getUTCDay() + 7) % 7));
  if (/\bnext week\b/.test(h)) return iso(addDays(today, ((1 - today.getUTCDay() + 7) % 7) || 7));
  if (/\b(end of (?:the )?month|this month)\b/.test(h)) return iso(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0)));
  if (/\bnext month\b/.test(h)) return iso(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1)));
  const wd = WEEKDAYS.findIndex((w) => h.includes(w));
  if (wd >= 0) {
    let diff = (wd - today.getUTCDay() + 7) % 7 || 7;
    if (/\bnext\s+(?:week\s+)?\w*day\b/.test(h) && diff < 7) diff += 7;
    return iso(addDays(today, diff));
  }
  const inN = h.match(/\bin\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(days?|weeks?)\b/);
  if (inN) {
    const n = /^\d+$/.test(inN[1]) ? Number(inN[1]) : NUM[inN[1]];
    return iso(addDays(today, inN[2].startsWith('week') ? n * 7 : n));
  }
  const md = h.match(new RegExp(`(${MONTHS.join('|')})\\s+(\\d{1,2})`));
  if (md) {
    const month = MONTHS.indexOf(md[1]);
    const day = Number(md[2]);
    if (day < 1 || day > 31) return null;
    let d = new Date(Date.UTC(today.getUTCFullYear(), month, day));
    if (d.getUTCMonth() !== month) return null;
    if (d.getTime() < today.getTime()) d = new Date(Date.UTC(today.getUTCFullYear() + 1, month, day));
    return iso(d);
  }
  return null;
}

/** Parses one sentence into an action, or null when it is not an instruction. */
export function parseSentence(sentence: string): RawItem | null {
  const s = tidy(sentence.replace(FILLER, ''));
  if (!s) return null;
  const candidates: Array<[string | null, string]> = [];
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^(?:please\s+)?(?:have|ask|tell|get)\s+(.{1,60}?)\s+to\s+(.+)$/i))) candidates.push([m[1], m[2]]);
  if ((m = s.match(/^(?:please\s+)?(?:have|let|get)\s+(.+)$/i))) {
    // "Have Dana draft …", "Let the SEO agent review …": the name is 1–4 words.
    const w = m[1].split(/\s+/);
    for (let k = 1; k <= Math.min(4, w.length - 1); k++) if (isAction(w.slice(k).join(' '))) { candidates.push([w.slice(0, k).join(' '), w.slice(k).join(' ')]); break; }
  }
  if ((m = s.match(/^(?:we|i)\s+(?:need|have|want)\s+to\s+(.+)$/i))) candidates.push([null, m[1]]);
  if ((m = s.match(/^(?:i|we)\s+(?:need|want|would like|'d like)\s+(.{1,60}?)\s+to\s+(.+)$/i))) candidates.push([m[1], m[2]]);
  if ((m = s.match(/^([A-Z][\w'-]*(?:\s+[A-Z][\w'-]*)?)\s*,\s*(?:please\s+|can you\s+|could you\s+)?(.+)$/)) && !isAction(m[1])) candidates.push([m[1], m[2]]);
  if ((m = s.match(/^((?:the\s+)?[\w'-]+(?:\s+[\w'-]+)?(?:\s+agent)?)\s+(?:should|needs to|must|will|can)\s+(.+)$/i)) && !/^(i|we|you|it|this|that|they|he|she)$/i.test(m[1]) && !isAction(m[1])) candidates.push([m[1], m[2]]);
  if ((m = s.match(/^(?:can|could|would)\s+you\s+(?:please\s+)?(.+?)\??$/i))) candidates.push([null, m[1]]);
  candidates.push([null, s]);
  const hit = candidates.map(([a, x]) => [a, tidy(x.replace(/^please\s+/i, ''))] as [string | null, string]).find(([, x]) => isAction(x));
  if (!hit) return null;
  let [assignee, action] = hit;
  const tail = action.match(/\s+(?:and\s+)?(?:assign|give)\s+(?:it|this|that)\s+to\s+(.{1,60})$/i);
  if (tail) { assignee = tail[1]; action = tidy(action.slice(0, tail.index)); }
  const due = extractDue(action);
  let clientHint: string | null = null;
  const forM = due.rest.match(/\bfor\s+(?:the\s+)?([A-Z][\w&'.-]*(?:\s+(?:[A-Z][\w&'.-]*|&))*)/);
  if (forM) clientHint = tidy(forM[1]);
  const title = cap(due.rest).slice(0, 200);
  return { sourceText: sentence.slice(0, 2000), title, assigneeHint: assignee ? tidy(assignee).slice(0, 120) : null, clientHint: clientHint?.slice(0, 200) ?? null, dueHint: due.dueHint?.slice(0, 120) ?? null, department: null };
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9& ]+/g, ' ').replace(/\s+/g, ' ').trim();

function matchAssignee(hint: string | null, dir: Directory): { kind: 'membership' | 'agent'; id: string } | null {
  if (!hint) return null;
  const h = norm(hint.replace(/^the\s+/i, ''));
  if (['me', 'myself', 'i'].includes(h)) return { kind: 'membership', id: dir.selfId };
  if (/\bagent\b/.test(h) || dir.agents.some((a) => norm(a.name) === h)) {
    const core = h.replace(/\bagent\b/, '').trim();
    const hits = dir.agents.filter((a) => norm(a.name) === h || (core && (norm(a.name).includes(core) || a.roleKey === core || norm(a.roleTitle).split(' ').includes(core))));
    if (hits.length === 1) return { kind: 'agent', id: hits[0].id };
    if (hits.length) return null;
  }
  const hits = dir.members.filter((p) => {
    const n = norm(p.name);
    return n === h || n.split(' ')[0] === h || norm(p.email.split('@')[0]) === h;
  });
  return hits.length === 1 ? { kind: 'membership', id: hits[0].id } : null;
}

function matchProject(text: string, clientHint: string | null, dir: Directory): { projectId: string | null; clientHint: string | null } {
  const t = ` ${norm(text)} `;
  const open = dir.projects.filter((p) => p.status === 'active' || p.status === 'paused');
  const byProject = open.filter((p) => norm(p.name).length > 3 && t.includes(` ${norm(p.name)} `));
  const clients = dir.clients.filter((c) => norm(c.name).length > 1 && t.includes(` ${norm(c.name)} `)).sort((a, b) => b.name.length - a.name.length);
  const client = clients[0] ?? null;
  const scoped = client ? byProject.filter((p) => p.clientId === client.id) : byProject;
  if (scoped.length === 1) return { projectId: scoped[0].id, clientHint: client?.name ?? scoped[0].clientName };
  if (client) {
    const mine = open.filter((p) => p.clientId === client.id && p.status === 'active');
    return { projectId: mine.length === 1 ? mine[0].id : null, clientHint: client.name };
  }
  return { projectId: null, clientHint };
}

/** Completes raw items (from the rules or a model) against the directory. */
export function resolveItems(raw: RawItem[], now: Date, dir: Directory): ProposedItem[] {
  return raw.slice(0, 40).map((r, position) => {
    const assignee = matchAssignee(r.assigneeHint, dir);
    const proj = matchProject(`${r.sourceText} ${r.title} ${r.clientHint ?? ''}`, r.clientHint, dir);
    const agent = assignee?.kind === 'agent' ? dir.agents.find((a) => a.id === assignee.id) : null;
    const roleDept = agent && (DEPARTMENTS as readonly string[]).includes(agent.roleKey) ? (agent.roleKey as Department) : null;
    return {
      ...r,
      position,
      clientHint: proj.clientHint,
      department: r.department ?? roleDept ?? departmentOf(`${r.title} ${r.sourceText}`),
      description: `From a voice note: "${r.sourceText}"`.slice(0, 4000),
      projectId: proj.projectId,
      assignee,
      dueAt: resolveDue(r.dueHint, now),
    };
  });
}

export function structureTranscript(text: string, now: Date, dir: Directory): ProposedItem[] {
  const raw = splitSentences(text).map(parseSentence).filter((x): x is RawItem => x !== null);
  return resolveItems(raw, now, dir);
}

/** Reads a model's JSON answer: {"items":[{title, assignee_hint, client_hint,
 *  due_hint, department, source_text}]}. Returns null if it is not that. */
export function parseModelItems(output: string): RawItem[] | null {
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let j: unknown;
  try { j = JSON.parse(output.slice(start, end + 1)); } catch { return null; }
  const items = (j as { items?: unknown })?.items;
  if (!Array.isArray(items)) return null;
  const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  const out: RawItem[] = [];
  for (const it of items.slice(0, 40)) {
    const o = (it ?? {}) as Record<string, unknown>;
    const title = str(o.title, 200);
    if (!title) continue;
    const dep = str(o.department, 20)?.toLowerCase() ?? null;
    out.push({
      title: cap(title), sourceText: str(o.source_text, 2000) ?? title, assigneeHint: str(o.assignee_hint, 120), clientHint: str(o.client_hint, 200), dueHint: str(o.due_hint, 120),
      department: dep && (DEPARTMENTS as readonly string[]).includes(dep) ? (dep as Department) : null,
    });
  }
  return out;
}
