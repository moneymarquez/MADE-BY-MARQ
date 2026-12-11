import { z } from 'zod';

// Automation workflow documents (master brief §7 Automation Studio): a
// directed acyclic graph of nodes (trigger, condition, action, AI step,
// wait, human approval) and edges, plus the deterministic test simulator.
//
// The simulator NEVER performs a side effect. Deterministic nodes (trigger,
// condition, set-field actions, waits) run against the test input; actions
// that would reach outside (send, create, book, charge, HTTP, notify) are
// recorded as "would do" with the exact payload they would carry; AI steps
// get their output from a hook (fixture output, or the agent gate when the
// assigned agent is certified); human approvals take their decision from the
// test input or stop the run there.

export const CATEGORIES = ['receptionists', 'sales', 'support', 'ecommerce', 'reputation', 'internal_ops', 'finance', 'custom'] as const;
export const NODE_TYPES = ['trigger', 'condition', 'action', 'ai_step', 'wait', 'human_approval'] as const;
export type NodeType = (typeof NODE_TYPES)[number];
export const ACTION_OPERATIONS = ['set_field', 'send_message', 'create_record', 'update_record', 'book_appointment', 'notify_team', 'http_request', 'charge_payment'] as const;
/** Operations that would reach outside the platform: never executed by the simulator. */
export const SIDE_EFFECT_OPERATIONS: ReadonlySet<string> = new Set(ACTION_OPERATIONS.filter((o) => o !== 'set_field'));
export const CONDITION_OPS = ['equals', 'not_equals', 'contains', 'exists', 'gt', 'lt'] as const;
export const MAX_NODES = 60;
export const MAX_EDGES = 120;

const KEY = /^[a-z][a-z0-9_-]{0,39}$/;
const PATH = /^[A-Za-z_][A-Za-z0-9_]{0,39}(\.[A-Za-z_][A-Za-z0-9_]{0,39}){0,7}$/;
const nodeKey = z.string().regex(KEY, 'A node key is lowercase letters, digits, - or _.');
const path = z.string().regex(PATH, 'A field is a dotted name like caller.phone.');
const text = (max: number) => z.string().max(max);
const scalar = z.union([z.string().max(500), z.number().finite(), z.boolean(), z.null()]);

const base = { key: nodeKey, label: z.string().trim().min(1).max(80), x: z.number().finite().min(-5000).max(5000), y: z.number().finite().min(-5000).max(5000), instructions: text(4000).default('') };
export const nodeSchema = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('trigger'), config: z.object({ event: z.string().trim().min(1).max(120) }).strict() }).strict(),
  z.object({ ...base, type: z.literal('condition'), config: z.object({ field: path, op: z.enum(CONDITION_OPS), value: scalar.default(null) }).strict() }).strict(),
  z.object({ ...base, type: z.literal('action'), config: z.object({ operation: z.enum(ACTION_OPERATIONS), service: text(60).default(''), field: path.nullable().default(null), value: z.string().max(500).nullable().default(null) }).strict() }).strict(),
  z.object({ ...base, type: z.literal('ai_step'), config: z.object({ outputField: path, fixtureOutput: text(4000).default(''), agentId: z.string().uuid().nullable().default(null), code: z.string().regex(/^[A-Z][A-Z0-9]{0,15}(-[A-Z0-9]{1,16}){0,3}$/).nullable().default(null) }).strict() }).strict(),
  z.object({ ...base, type: z.literal('wait'), config: z.object({ minutes: z.number().int().min(0).max(43200) }).strict() }).strict(),
  z.object({ ...base, type: z.literal('human_approval'), config: z.object({ approver: z.enum(['owner', 'manager', 'staff', 'client']), question: z.string().trim().min(1).max(500) }).strict() }).strict(),
]);
export const edgeSchema = z.object({ from: nodeKey, to: nodeKey, branch: z.enum(['true', 'false']).nullable().default(null) }).strict();
export const graphSchema = z.object({ nodes: z.array(nodeSchema).max(MAX_NODES), edges: z.array(edgeSchema).max(MAX_EDGES) }).strict();
export type WorkflowNode = z.infer<typeof nodeSchema>;
export type WorkflowEdge = z.infer<typeof edgeSchema>;
export type Graph = z.infer<typeof graphSchema>;

/** Structural problems (empty when the graph is valid). Saving requires none. */
export function graphProblems(g: Graph): string[] {
  const out: string[] = [];
  const keys = new Set<string>();
  for (const n of g.nodes) {
    if (keys.has(n.key)) out.push(`Two nodes share the key ${n.key}.`);
    keys.add(n.key);
  }
  const triggers = g.nodes.filter((n) => n.type === 'trigger');
  if (g.nodes.length && triggers.length !== 1) out.push('A workflow has exactly one trigger.');
  const byKey = new Map(g.nodes.map((n) => [n.key, n]));
  const seen = new Set<string>();
  for (const e of g.edges) {
    const a = byKey.get(e.from);
    const b = byKey.get(e.to);
    if (!a || !b) { out.push(`The connection ${e.from} → ${e.to} names a node that does not exist.`); continue; }
    if (e.from === e.to) out.push(`${a.label} cannot connect to itself.`);
    if (b.type === 'trigger') out.push(`Nothing can lead into the trigger (${b.label}).`);
    if (a.type === 'condition' && !e.branch) out.push(`A connection from the condition “${a.label}” needs a branch (true or false).`);
    if (a.type !== 'condition' && e.branch) out.push(`Only a condition’s connections have a branch (${a.label}).`);
    const k = `${e.from}>${e.to}>${e.branch ?? ''}`;
    if (seen.has(k)) out.push(`The connection ${a.label} → ${b.label} is listed twice.`);
    seen.add(k);
  }
  if (!out.length && topoOrder(g) === null) out.push('The workflow has a loop. Connections must not lead back to an earlier step.');
  return out;
}

/** Kahn's algorithm; null when there is a cycle. Ties keep document order. */
export function topoOrder(g: Graph): WorkflowNode[] | null {
  const indeg = new Map(g.nodes.map((n) => [n.key, 0]));
  for (const e of g.edges) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  const ready = g.nodes.filter((n) => indeg.get(n.key) === 0);
  const out: WorkflowNode[] = [];
  while (ready.length) {
    const n = ready.shift()!;
    out.push(n);
    for (const e of g.edges.filter((x) => x.from === n.key)) {
      const d = (indeg.get(e.to) ?? 0) - 1;
      indeg.set(e.to, d);
      if (d === 0) ready.push(g.nodes.find((x) => x.key === e.to)!);
    }
  }
  return out.length === g.nodes.length ? out : null;
}

// ── Paths and templates ─────────────────────────────────────────────────
export function getPath(o: unknown, p: string): unknown {
  let cur: unknown = o;
  for (const k of p.split('.')) {
    if (!cur || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, k)) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}
export function setPath(o: Record<string, unknown>, p: string, v: unknown) {
  const ks = p.split('.');
  let cur: Record<string, unknown> = o;
  for (const k of ks.slice(0, -1)) {
    const next = cur[k];
    if (!next || typeof next !== 'object' || Array.isArray(next)) cur[k] = {};
    cur = cur[k] as Record<string, unknown>;
  }
  cur[ks[ks.length - 1]] = v;
}
/** {{caller.name}} → the value from the run data (missing → empty). */
export function render(t: string, data: unknown): string {
  return t.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_.]{0,200})\s*\}\}/g, (_m, p: string) => {
    const v = PATH.test(p) ? getPath(data, p) : undefined;
    return v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
}

export function evalCondition(c: { field: string; op: (typeof CONDITION_OPS)[number]; value: string | number | boolean | null }, data: unknown): boolean {
  const v = getPath(data, c.field);
  switch (c.op) {
    case 'exists': return v !== undefined && v !== null && v !== '';
    case 'equals': return v === c.value || (v !== undefined && v !== null && c.value !== null && String(v) === String(c.value));
    case 'not_equals': return !(v === c.value || (v !== undefined && v !== null && c.value !== null && String(v) === String(c.value)));
    case 'contains': return typeof v === 'string' ? v.toLowerCase().includes(String(c.value ?? '').toLowerCase()) : Array.isArray(v) ? v.some((x) => String(x) === String(c.value)) : false;
    case 'gt': return typeof v === 'number' && typeof c.value === 'number' && v > c.value;
    case 'lt': return typeof v === 'number' && typeof c.value === 'number' && v < c.value;
  }
}

// ── Simulator ───────────────────────────────────────────────────────────
export type StepOutcome = 'ran' | 'would_do' | 'ai_output' | 'approved' | 'rejected' | 'waiting_approval' | 'error';
export interface StepResult { nodeKey: string; label: string; type: NodeType; outcome: StepOutcome; detail: string; durationMs: number; costMinor: number; source?: string }
export interface SimResult { status: 'passed' | 'failed' | 'stopped'; steps: StepResult[]; error: string | null; costMinor: number; costLabels: string[]; data: Record<string, unknown> }
export interface AiHook { (node: Extract<WorkflowNode, { type: 'ai_step' }>, data: Record<string, unknown>): Promise<{ output: string; costMinor: number; label: string }> }

const OP_TEXT: Record<string, string> = {
  send_message: 'Would send a message', create_record: 'Would create a record', update_record: 'Would update a record', book_appointment: 'Would book an appointment',
  notify_team: 'Would notify the team', http_request: 'Would call an external service', charge_payment: 'Would charge a payment',
};

export async function simulate(g: Graph, input: { data: Record<string, unknown>; approvals?: Record<string, boolean> }, ai: AiHook, clock: () => number = () => performance.now()): Promise<SimResult> {
  const problems = graphProblems(g);
  if (problems.length) return { status: 'failed', steps: [], error: problems.join(' '), costMinor: 0, costLabels: [], data: input.data };
  if (!g.nodes.length) return { status: 'failed', steps: [], error: 'The workflow has no steps yet.', costMinor: 0, costLabels: [], data: input.data };
  const order = topoOrder(g)!;
  const data = structuredClone(input.data);
  const ran = new Map<string, { branch: boolean | null; pass: boolean }>();
  const steps: StepResult[] = [];
  let cost = 0;
  const labels = new Set<string>();
  for (const n of order) {
    const incoming = g.edges.filter((e) => e.to === n.key);
    const active = n.type === 'trigger' || incoming.some((e) => {
      const s = ran.get(e.from);
      if (!s || !s.pass) return false;
      return e.branch === null || String(s.branch) === e.branch;
    });
    if (!active) continue;
    const t0 = clock();
    const step = (outcome: StepOutcome, detail: string, extra: Partial<StepResult> = {}) => {
      steps.push({ nodeKey: n.key, label: n.label, type: n.type, outcome, detail, durationMs: Math.max(0, Math.round((clock() - t0) * 1000) / 1000), costMinor: 0, ...extra });
    };
    try {
      if (n.type === 'trigger') {
        step('ran', `Started by “${n.config.event}” with the test input.`);
        ran.set(n.key, { branch: null, pass: true });
      } else if (n.type === 'condition') {
        const r = evalCondition(n.config, data);
        step('ran', `${n.config.field} ${n.config.op.replace('_', ' ')}${n.config.op === 'exists' ? '' : ` ${JSON.stringify(n.config.value)}`} → ${r ? 'true' : 'false'}.`);
        ran.set(n.key, { branch: r, pass: true });
      } else if (n.type === 'action') {
        if (n.config.operation === 'set_field') {
          if (!n.config.field) throw new Error(`“${n.label}” sets a field but names none.`);
          const v = render(n.config.value ?? '', data);
          setPath(data, n.config.field, v);
          step('ran', `Set ${n.config.field} to “${v}”.`);
        } else {
          const payload = render(n.instructions, data);
          step('would_do', `${OP_TEXT[n.config.operation]}${n.config.service ? ` through ${n.config.service}` : ''}. Not performed in a test.${payload ? ` Payload: ${payload.slice(0, 500)}` : ''}`);
        }
        ran.set(n.key, { branch: null, pass: true });
      } else if (n.type === 'ai_step') {
        const r = await ai(n, data);
        setPath(data, n.config.outputField, r.output);
        cost += r.costMinor;
        labels.add(r.label);
        step('ai_output', `${r.output.slice(0, 500)}`, { costMinor: r.costMinor, source: r.label });
        ran.set(n.key, { branch: null, pass: true });
      } else if (n.type === 'wait') {
        step('ran', `Would wait ${n.config.minutes} minute(s); the test does not wait.`);
        ran.set(n.key, { branch: null, pass: true });
      } else if (n.type === 'human_approval') {
        const d = input.approvals?.[n.key];
        if (d === undefined) {
          step('waiting_approval', `Waits for the ${n.config.approver} to answer: ${n.config.question} The test stops here; give a decision for ${n.key} in the test input to continue.`);
          return { status: 'stopped', steps, error: null, costMinor: cost, costLabels: [...labels], data };
        }
        step(d ? 'approved' : 'rejected', `Test decision for “${n.config.question}”: ${d ? 'approved' : 'rejected'}.`);
        ran.set(n.key, { branch: null, pass: d });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'The step failed.';
      step('error', msg);
      return { status: 'failed', steps, error: `${n.label}: ${msg}`, costMinor: cost, costLabels: [...labels], data };
    }
  }
  return { status: 'passed', steps, error: null, costMinor: cost, costLabels: [...labels], data };
}

// ── Templates ───────────────────────────────────────────────────────────
/** The receptionist flow from the brief: incoming call → AI → qualify →
 *  schedule → CRM → confirmation. Every external step is an action the
 *  simulator only records. */
export function receptionistTemplate(): Graph {
  const n = (key: string, label: string, x: number, y: number, rest: Record<string, unknown>) => ({ key, label, x, y, instructions: '', ...rest }) as WorkflowNode;
  return {
    nodes: [
      n('call', 'Incoming call', 40, 120, { type: 'trigger', config: { event: 'Incoming call to the client’s number' } }),
      n('ai', 'AI receptionist', 260, 120, { type: 'ai_step', instructions: 'Greet the caller, answer from the knowledge entries and collect the qualification answers.', config: { outputField: 'summary', fixtureOutput: '', agentId: null, code: null } }),
      n('qualify', 'Qualified?', 480, 120, { type: 'condition', config: { field: 'qualified', op: 'equals', value: true } }),
      n('schedule', 'Schedule', 700, 40, { type: 'action', instructions: 'Book {{caller.name}} for the first open slot.', config: { operation: 'book_appointment', service: 'Calendar', field: null, value: null } }),
      n('crm', 'Update CRM', 920, 40, { type: 'action', instructions: 'Create or update the contact {{caller.name}} ({{caller.phone}}) with the call summary.', config: { operation: 'create_record', service: 'CRM', field: null, value: null } }),
      n('confirm', 'Confirmation', 1140, 40, { type: 'action', instructions: 'Text {{caller.phone}} the booking confirmation.', config: { operation: 'send_message', service: 'SMS', field: null, value: null } }),
      n('message', 'Take a message', 700, 220, { type: 'action', instructions: 'Notify the team: {{caller.name}} called and was not qualified.', config: { operation: 'notify_team', service: 'Email', field: null, value: null } }),
    ],
    edges: [
      { from: 'call', to: 'ai', branch: null }, { from: 'ai', to: 'qualify', branch: null },
      { from: 'qualify', to: 'schedule', branch: 'true' }, { from: 'schedule', to: 'crm', branch: null }, { from: 'crm', to: 'confirm', branch: null },
      { from: 'qualify', to: 'message', branch: 'false' },
    ],
  };
}

export function blankTemplate(): Graph {
  return { nodes: [{ key: 'start', label: 'Trigger', type: 'trigger', x: 40, y: 120, instructions: '', config: { event: 'Describe what starts this workflow' } }], edges: [] };
}
