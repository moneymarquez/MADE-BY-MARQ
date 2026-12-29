import { useState, type FormEvent } from 'react';
import { Badge, Field, Table, View, day, label, money, post, useAction, useAsk, useHashTarget, useResource, when, todayIn } from './lib';
import { agentRunMessage, minutesBetween } from './messages';
import { OptionCosts } from './proposal-costs';
import { Toggle } from './ui/switch';

// Record-level panels for the commercial path, meetings, projects, service
// and agents. Every button maps to one server action that re-checks role,
// scope, state and step-up; the UI only decides what is worth showing.

type Role = 'owner' | 'manager' | 'staff';
const key = () => `ui-${crypto.randomUUID()}`;
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

const PLANS: Record<string, Array<{ label: string; percent: number; dueDays: number }>> = {
  full: [{ label: 'Payment in full', percent: 100, dueDays: 0 }],
  half: [{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'Balance', percent: 50, dueDays: 30 }],
  thirds: [{ label: 'First payment', percent: 34, dueDays: 0 }, { label: 'Second payment', percent: 33, dueDays: 30 }, { label: 'Third payment', percent: 33, dueDays: 60 }],
};

// ── Proposal options builder (DEV-132) ─────────────────────────────────
// The browser sends only catalog version (or recommendation) ids, quantities
// and a price point. Prices, totals and installments come from the server
// (Reprice and Save both price on the server); any edit clears the shown
// totals until the next reprice.
type Fee = 'one_time' | 'setup' | 'recurring';
type BCustom = { name: string; description: string; unitMinor: number; feeType: Fee; interval: 'month' | 'year' | null; reason: string; deliverables: string[] };
type BLine = {
  catalogVersionId?: string; recommendationId?: string; custom?: BCustom; quantity: number; pricePoint: 'min' | 'max'; label: string; range: boolean;
  override?: { unitMinor: number; reason: string } | null;
  discount?: { percent: number | null; amountMinor: number | null; reason: string } | null;
};
const FEE_LABEL: Record<Fee, string> = { one_time: 'one-time', setup: 'setup fee', recurring: 'recurring' };
const cents = (v: unknown) => { const n = Number(String(v ?? '').replace(/[^0-9.]/g, '')); return String(v ?? '').trim() === '' || !Number.isFinite(n) ? null : Math.round(n * 100); };
const adjusted = (l: BLine) => [l.override ? `price ${money(l.override.unitMinor)}` : '', l.discount ? `discount ${l.discount.percent != null ? `${l.discount.percent}%` : money(l.discount.amountMinor ?? 0)}` : ''].filter(Boolean).join(', ');

/** The custom-line form: a service the catalog doesn't have, priced by hand,
 *  with a reason. The owner confirms it line by line at approval. */
function CustomLineForm({ n, onAdd }: { n: number; onAdd: (c: BCustom) => void }) {
  const empty = { name: '', description: '', price: '', feeType: 'one_time' as Fee, interval: 'month' as 'month' | 'year', reason: '', deliverables: '' };
  const [f, setF] = useState(empty);
  const unit = cents(f.price);
  const ok = f.name.trim() && f.reason.trim() && unit != null;
  return (
    <details className="custom-line">
      <summary>Add a custom line to option {n}</summary>
      <p className="muted small">For larger engagements: a service the catalog doesn’t have. The owner confirms every custom line before the proposal is approved.</p>
      <div className="row wrap">
        <Field label={`Custom service name (option ${n})`}><input maxLength={200} value={f.name} onChange={(x) => setF({ ...f, name: x.target.value })} /></Field>
        <Field label={`Price (option ${n})`} hint="In dollars"><input inputMode="decimal" value={f.price} onChange={(x) => setF({ ...f, price: x.target.value })} /></Field>
        <Field label={`Fee type (option ${n})`}><select value={f.feeType} onChange={(x) => setF({ ...f, feeType: x.target.value as Fee })}><option value="one_time">One-time</option><option value="setup">Setup fee</option><option value="recurring">Recurring (retainer)</option></select></Field>
        {f.feeType === 'recurring' ? <Field label={`Billed every (option ${n})`}><select value={f.interval} onChange={(x) => setF({ ...f, interval: x.target.value as 'month' | 'year' })}><option value="month">Month</option><option value="year">Year</option></select></Field> : null}
      </div>
      <Field label={`What the client gets (option ${n}, client-visible)`}><input maxLength={2000} value={f.description} onChange={(x) => setF({ ...f, description: x.target.value })} /></Field>
      <Field label={`Deliverables (option ${n})`} hint="One per line; the client sees these"><textarea rows={2} value={f.deliverables} onChange={(x) => setF({ ...f, deliverables: x.target.value })} /></Field>
      <Field label={`Why it isn’t a catalog service (option ${n}, team only)`}><input maxLength={500} value={f.reason} onChange={(x) => setF({ ...f, reason: x.target.value })} /></Field>
      <button type="button" className="secondary" disabled={!ok} onClick={() => { onAdd({ name: f.name.trim(), description: f.description.trim(), unitMinor: unit!, feeType: f.feeType, interval: f.feeType === 'recurring' ? f.interval : null, reason: f.reason.trim(), deliverables: lines(f.deliverables) }); setF(empty); }}>Add custom line</button>
    </details>
  );
}
type BOption = { name: string; summary: string; lines: BLine[] };

function OptionsBuilder({ e, onSaved }: { e: any; onSaved: () => void }) {
  const [src, reloadSrc] = useResource<any>(`/api/engagements/${e.id}/proposal-builder`);
  const a = useAction();
  const q = useAsk();
  const [scope, setScope] = useState('');
  const [plan, setPlan] = useState('half');
  const [notes, setNotes] = useState('');
  const [opts, setOpts] = useState<BOption[]>([{ name: 'Essential', summary: '', lines: [] }]);
  const [pick, setPick] = useState<Record<number, string>>({});
  const [priced, setPriced] = useState<any | null>(null);
  const change = (next: BOption[]) => { setOpts(next); setPriced(null); };
  const setOpt = (i: number, o: Partial<BOption>) => change(opts.map((x, j) => (j === i ? { ...x, ...o } : x)));
  const setLine = (i: number, k: number, l: Partial<BLine>) => setOpt(i, { lines: opts[i].lines.map((x, j) => (j === k ? { ...x, ...l } : x)) });
  const payload = () => ({
    currency: 'usd', scope, internalNotes: notes || undefined, paymentPlan: PLANS[plan],
    options: opts.map((o) => ({ name: o.name, summary: o.summary || undefined, lines: o.lines.map((l) => ({
      ...(l.custom ? { custom: { ...l.custom, description: l.custom.description || null } } : l.recommendationId ? { recommendationId: l.recommendationId } : { catalogVersionId: l.catalogVersionId }),
      quantity: l.quantity, ...(l.custom ? {} : { pricePoint: l.pricePoint }), ...(l.override ? { override: l.override } : {}), ...(l.discount ? { discount: l.discount } : {}),
    })) })),
  });
  // A price override and a discount, each with a reason the owner sees when
  // confirming the line at approval.
  const adjustLine = async (i: number, k: number) => {
    const l = opts[i].lines[k];
    const v = await q.ask({
      title: `Adjust the price: ${l.label}`,
      body: 'Leave a field empty for none. The owner confirms every override and discount, line by line, before the proposal is approved.',
      fields: [
        ...(l.custom ? [] : [{ name: 'price', label: 'Price per unit instead of the catalog price ($)', type: 'text' as const, initial: l.override ? (l.override.unitMinor / 100).toFixed(2) : '' }]),
        { name: 'percent', label: 'Discount (%)', type: 'text', initial: l.discount?.percent ?? '' },
        { name: 'amount', label: 'Or a discount amount ($)', type: 'text', initial: l.discount?.amountMinor != null ? (l.discount.amountMinor / 100).toFixed(2) : '' },
        { name: 'reason', label: 'Reason (team only; recorded)', type: 'textarea', initial: l.override?.reason ?? l.discount?.reason ?? '' },
      ],
      confirmLabel: 'Apply',
    });
    if (!v) return;
    const price = cents(v.price), amount = cents(v.amount);
    const pct = String(v.percent ?? '').trim() === '' ? null : Math.round(Number(v.percent));
    const reason = String(v.reason ?? '').trim();
    if ((price != null || pct != null || amount != null) && !reason) { a.setMsg({ ok: false, text: 'An override or a discount needs a reason.' }); return; }
    if (pct != null && amount != null) { a.setMsg({ ok: false, text: 'Give a discount percent or an amount, not both.' }); return; }
    setLine(i, k, { override: price != null ? { unitMinor: price, reason } : null, discount: pct != null || amount != null ? { percent: pct, amountMinor: amount, reason } : null });
  };
  const reprice = () => void a.run(async () => setPriced(await post(`/api/engagements/${e.id}/proposal-options/preview`, payload())), 'Repriced on the server.');
  const save = (ev: FormEvent) => {
    ev.preventDefault();
    void a.run(async () => {
      await post(`/api/engagements/${e.id}/proposal-options`, payload());
      setScope(''); setNotes(''); setOpts([{ name: 'Essential', summary: '', lines: [] }]); setPriced(null);
      onSaved();
    }, 'Proposal with options saved as a draft. Submit it for owner approval when ready.');
  };
  // The price dialog renders outside this form: its own form's submit must
  // not bubble (through React) into "Save proposal".
  return (
    <>
    <form className="stack" onSubmit={save} aria-label="Proposal with options">
      <h4>New proposal from the catalog (up to 3 options)</h4>
      <View r={src} retry={reloadSrc}>
        {(d) => {
          const usable = d.catalog.filter((c: any) => c.usable);
          const flagged = d.catalog.filter((c: any) => !c.usable);
          const addCatalog = (i: number) => {
            const c = usable.find((x: any) => x.versionId === pick[i]);
            if (!c) return;
            setOpt(i, { lines: [...opts[i].lines, { catalogVersionId: c.versionId, quantity: 1, pricePoint: 'min', label: `${c.name} (${c.code})`, range: c.priceMinMinor !== c.priceMaxMinor }] });
          };
          return (
            <>
              {d.blockers.length ? <p className="note warn" role="status">{d.blockers.length} unresolved diagnostic blocker{d.blockers.length === 1 ? '' : 's'}: submit stays blocked until {d.blockers.length === 1 ? 'it is' : 'they are'} resolved.</p> : null}
              {flagged.length ? (
                <details>
                  <summary>{flagged.length} catalog service{flagged.length === 1 ? '' : 's'} cannot be added yet</summary>
                  <ul>{flagged.map((c: any) => <li key={c.itemId}>{c.name} ({c.code}) <Badge v="unapproved" /> <span className="muted small">{c.reason}</span></li>)}</ul>
                </details>
              ) : null}
              <div className="option-list">
                {opts.map((o, i) => (
                  <fieldset key={i} className="option">
                    <legend>Option {i + 1}{o.name ? `: ${o.name}` : ''}</legend>
                    <div className="row wrap">
                      <Field label={`Option ${i + 1} name`}><input required maxLength={60} value={o.name} onChange={(x) => setOpt(i, { name: x.target.value })} /></Field>
                      <Field label={`Option ${i + 1} summary (client-visible)`}><input maxLength={2000} value={o.summary} onChange={(x) => setOpt(i, { summary: x.target.value })} /></Field>
                    </div>
                    {o.lines.length ? (
                      <ul className="kv">
                        {o.lines.map((l, k) => {
                          const sp = priced?.options?.[i]?.lines?.[k];
                          return (
                            <li key={k}>
                              <span>
                                {l.label}{l.recommendationId ? <span className="muted small"> (from the diagnostic)</span> : null}
                                {l.custom ? <span className="muted small"> (custom, {FEE_LABEL[l.custom.feeType]}{l.custom.interval ? ` per ${l.custom.interval}` : ''})</span> : null}
                                {adjusted(l) ? <span className="muted small"> · {adjusted(l)}: needs owner confirmation</span> : null}
                                {sp ? ` · ${money(sp.unitMinor)} each${sp.discountMinor ? `, ${money(sp.discountMinor)} off` : ''} · ${money(sp.amountMinor)}${sp.feeType === 'recurring' ? ` per ${sp.interval}` : ''}` : ''}
                              </span>
                              <span className="row">
                                <Field label={`Quantity: ${l.label}`}><input type="number" min={1} max={1000} value={l.quantity} onChange={(x) => setLine(i, k, { quantity: Math.max(1, Math.min(1000, Number(x.target.value) || 1)) })} /></Field>
                                {l.range || l.recommendationId ? (
                                  <Field label={`Approved price point: ${l.label}`}><select value={l.pricePoint} onChange={(x) => setLine(i, k, { pricePoint: x.target.value as 'min' | 'max' })}><option value="min">Low end of the approved range</option><option value="max">High end of the approved range</option></select></Field>
                                ) : null}
                                <button type="button" className="secondary" onClick={() => void adjustLine(i, k)}>Adjust price: {l.label}</button>
                                <button type="button" className="secondary" onClick={() => setOpt(i, { lines: o.lines.filter((_, j) => j !== k) })}>Remove {l.label}</button>
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    ) : <p className="muted small">No lines yet.</p>}
                    <div className="row wrap">
                      <Field label={`Add a catalog service to option ${i + 1}`}>
                        <select value={pick[i] ?? ''} onChange={(x) => setPick({ ...pick, [i]: x.target.value })}>
                          <option value="">Choose an approved service…</option>
                          {usable.map((c: any) => <option key={c.versionId} value={c.versionId}>{c.name} ({c.code}) · {c.priceMinMinor === c.priceMaxMinor ? money(c.priceMinMinor, c.currency) : `${money(c.priceMinMinor, c.currency)}–${money(c.priceMaxMinor, c.currency)}`} per {label(c.unit)}</option>)}
                          {flagged.map((c: any) => <option key={c.itemId} disabled>{c.name} ({c.code}) · price unapproved</option>)}
                        </select>
                      </Field>
                      <button type="button" className="secondary" disabled={!pick[i]} onClick={() => addCatalog(i)}>Add line</button>
                      {d.recommendations.filter((r: any) => r.usable).map((r: any) => (
                        <button key={r.id} type="button" className="secondary" onClick={() => setOpt(i, { lines: [...o.lines, { recommendationId: r.id, quantity: 1, pricePoint: 'min', label: `${r.name} (${r.itemCode})`, range: false }] })}>Add recommended: {r.title}</button>
                      ))}
                      {opts.length > 1 ? <button type="button" className="secondary" onClick={() => change(opts.filter((_, j) => j !== i))}>Remove option {i + 1}</button> : null}
                    </div>
                    <CustomLineForm n={i + 1} onAdd={(c) => setOpt(i, { lines: [...o.lines, { custom: c, quantity: 1, pricePoint: 'min', label: `${c.name} (custom)`, range: false }] })} />
                    <p className="small"><strong>Server total:</strong> {priced?.options?.[i] ? <>{money(priced.options[i].totalMinor)} up front{priced.options[i].recurring?.length ? <>, then {priced.options[i].recurring.map((r: any) => `${money(r.amountMinor)} per ${r.interval}`).join(' and ')} (billed separately)</> : null}</> : 'reprice to see it'}</p>
                  </fieldset>
                ))}
              </div>
              {opts.length < d.maxOptions ? (
                <button type="button" className="secondary" onClick={() => change([...opts, { name: d.defaultNames[opts.length] ?? `Option ${opts.length + 1}`, summary: '', lines: [] }])}>Add option</button>
              ) : null}
              {priced?.problems?.length ? (
                <div className="note warn" role="status"><p>Submit will be blocked until these are fixed:</p><ul>{priced.problems.map((p: any, k: number) => <li key={k}>{p.message}</li>)}</ul></div>
              ) : null}
            </>
          );
        }}
      </View>
      <Field label="What the client gets across all options"><textarea required rows={3} value={scope} onChange={(x) => { setScope(x.target.value); setPriced(null); }} /></Field>
      <div className="row wrap">
        <Field label="Installments (applied to each option)"><select value={plan} onChange={(x) => { setPlan(x.target.value); setPriced(null); }}><option value="full">In full</option><option value="half">50% / 50% (30 days)</option><option value="thirds">Three monthly</option></select></Field>
      </div>
      <Field label="Team-only notes for this version"><textarea rows={2} value={notes} onChange={(x) => setNotes(x.target.value)} /></Field>
      <div className="row wrap">
        <button type="button" className="secondary" disabled={a.busy || opts.some((o) => !o.lines.length)} onClick={reprice}>Reprice on the server</button>
        <button type="submit" disabled={a.busy || opts.some((o) => !o.lines.length)}>Save proposal with options</button>
      </div>
      {a.node}
    </form>
    {q.node}
    </>
  );
}

/** An options version: each option's lines and server totals, with any line
 *  whose price the catalog no longer approves flagged. */
function OptionsView({ p, owner }: { p: any; owner: boolean }) {
  const flag = (o: string, l: string) => (p.price_flags ?? []).find((x: any) => x.option === o && x.line === l);
  return (
    <details>
      <summary>Version {p.version}: {p.options.length} option{p.options.length === 1 ? '' : 's'}{p.accepted_option ? ` (accepted: ${p.options.find((o: any) => o.key === p.accepted_option)?.name})` : ''}</summary>
      {p.options.map((o: any) => (
        <section key={o.key} aria-label={`Option ${o.name}`}>
          <h5>{o.name} · {money(o.totalMinor, p.currency)}{o.recurring?.length ? `, then ${o.recurring.map((r: any) => `${money(r.amountMinor, p.currency)} per ${r.interval}`).join(' and ')}` : ''}{p.accepted_option === o.key ? <> <Badge v="accepted" /></> : null}</h5>
          {o.summary ? <p className="small">{o.summary}</p> : null}
          <ul>
            {o.lines.map((l: any) => {
              const f = flag(o.key, l.key);
              const what = l.kind === 'custom' ? 'custom' : `${l.code} v${l.catalogVersion}`;
              return (
                <li key={l.key}>
                  {l.name} ({what}) × {l.quantity} at {money(l.unitMinor, p.currency)}{l.override && l.listUnitMinor != null ? ` (catalog ${money(l.listUnitMinor, p.currency)})` : ''}{l.discountMinor ? `, less ${money(l.discountMinor, p.currency)}` : ''} = {money(l.amountMinor, p.currency)}{l.feeType === 'recurring' ? ` per ${l.interval}` : l.feeType === 'setup' ? ' (setup fee)' : ''}
                  {f?.status === 'unapproved' ? <> <Badge v="unapproved" /> <span className="muted small">{f.reason}</span></> : null}
                  {f?.status === 'confirm' ? <> <Badge v={p.status === 'draft' ? 'needs_owner' : 'owner_confirmed'} /> <span className="muted small">{f.reason?.replace(/^needs your confirmation: /, '')}</span></> : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {owner ? <OptionCosts proposalId={p.id} /> : null}
    </details>
  );
}

// ── Proposals, agreements, payments ─────────────────────────────────────
const CLOSE_STEPS = [['awaiting_signature', 'Awaiting signature'], ['awaiting_payment', 'Awaiting payment'], ['paid', 'Paid'], ['countersigned', 'Countersigned']] as const;
/** Contract to cash: the client signs, is sent to the pay page for payment
 *  1, and the owner countersigns once that payment is verified. */
function CloseSteps({ status }: { status: string }) {
  const at = CLOSE_STEPS.findIndex(([k]) => k === status);
  return (
    <>
      <h4>Contract and first payment</h4>
      {at < 0 ? <p className="muted small">The agreement has not been sent yet.</p> : (
        <ol className="stages" aria-label="Contract and first payment">
          {CLOSE_STEPS.map(([k, t], i) => (
            <li key={k} className={i < at || (i === at && k === 'countersigned') ? 'done' : i === at ? 'now' : undefined} aria-current={i === at ? 'step' : undefined}>{t}</li>
          ))}
        </ol>
      )}
    </>
  );
}

export function CommercialPanel({ e, contacts, role, onChange }: { e: any; contacts: any[]; role: Role; onChange: () => void }) {
  const [r, reload] = useResource<any>(`/api/engagements/${e.id}/commercial`);
  const [payLink, setPayLink] = useState<{ id: string; url: string; expiresAt: string } | null>(null);
  const a = useAction();
  const q = useAsk();
  const [agr, setAgr] = useState({ templateRef: '', templateVersion: '1', agencySignerName: '', agencySignerEmail: '' });
  const primary = contacts.find((c) => c.id === e.primary_contact_id);
  const done = () => { reload(); onChange(); };
  // New Project links here (#proposal-, #agreement-, #payment-<engagement>).
  useHashTarget([`proposal-${e.id}`, `agreement-${e.id}`, `payment-${e.id}`], r.state === 'ready');
  return (
    <details className="panel" aria-label="Proposal, agreement and payment">
      <summary>Proposal, agreement and payment</summary>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <h4 id={`proposal-${e.id}`}>Proposals</h4>
            <Table empty="No proposal yet." rows={d.proposals} cols={[
              ['Version', (p) => `v${p.version}`],
              ['Status', (p) => <Badge v={p.status} />],
              ['Total', (p) => p.options && !p.accepted_option ? `${p.options.length} option${p.options.length === 1 ? '' : 's'}, from ${money(p.total_minor, p.currency)}` : money(p.total_minor, p.currency)],
              ['Expires', (p) => day(p.expires_at)],
              ['Action', (p) => p.status === 'draft' ? (
                <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/proposals/${p.id}/submit`, {}); done(); }, 'Sent to the owner for approval.')}>Submit for approval</button>
              ) : (p.status === 'approved' || p.status === 'sent') && primary ? (
                <div className="row">
                  {(p.options ?? [null]).map((o: any) => (
                    <button key={o?.key ?? 'all'} type="button" className="secondary" disabled={a.busy} onClick={() => void (async () => { if (await q.ask({ title: 'Record acceptance', body: `Record that ${primary.full_name} accepted version ${p.version}${o ? `, option “${o.name}” (${money(o.totalMinor, p.currency)})` : ''}, exactly as approved?`, confirmLabel: 'Record acceptance' })) await a.run(async () => { await post(`/api/proposals/${p.id}/record-acceptance`, { contentHash: p.approved_hash ?? p.content_hash, contactId: primary.id, ...(o ? { option: o.key } : {}) }); done(); }, 'Acceptance recorded.'); })()}>{o ? `Record acceptance: ${o.name}` : 'Record acceptance'}</button>
                  ))}
                </div>
              ) : '—'],
            ]} />
            {d.proposals.filter((p: any) => p.options && p.status !== 'superseded').map((p: any) => <OptionsView key={p.id} p={p} owner={role === 'owner'} />)}
            {d.proposals.some((p: any) => p.status === 'accepted') && !d.agreements.some((x: any) => !['cancelled', 'declined', 'expired'].includes(x.status)) ? (
              <form className="stack" onSubmit={(ev) => { ev.preventDefault(); const p = d.proposals.find((x: any) => x.status === 'accepted'); void a.run(async () => { await post(`/api/proposals/${p.id}/agreement`, agr); done(); }, 'Agreement draft created. The owner approves the send.'); }}>
                <h4>Create the agreement</h4>
                <div className="row wrap">
                  <Field label="DocuSeal template id"><input required value={agr.templateRef} onChange={(x) => setAgr({ ...agr, templateRef: x.target.value })} /></Field>
                  <Field label="Template version"><input required value={agr.templateVersion} onChange={(x) => setAgr({ ...agr, templateVersion: x.target.value })} /></Field>
                  <Field label="Agency signer name"><input required value={agr.agencySignerName} onChange={(x) => setAgr({ ...agr, agencySignerName: x.target.value })} /></Field>
                  <Field label="Agency signer email"><input required type="email" value={agr.agencySignerEmail} onChange={(x) => setAgr({ ...agr, agencySignerEmail: x.target.value })} /></Field>
                </div>
                <button type="submit" disabled={a.busy}>Create agreement draft</button>
              </form>
            ) : null}
            {d.close ? <CloseSteps status={d.close} /> : null}
            <h4 id={`agreement-${e.id}`}>Agreements</h4>
            <Table empty="No agreement yet." rows={d.agreements} cols={[
              ['Version', (x) => `v${x.version}`],
              ['Status', (x) => <Badge v={x.status} />],
              ['Client signed', (x) => when(x.client_signed_at)],
              ['Countersigned', (x) => when(x.countersigned_at)],
              ['Action', (x) => role !== 'owner' ? '—' : x.status === 'client_signed' ? (
                <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/agreements/${x.id}/countersign`, {}); done(); }, 'Countersigned. The onboarding checklist was created.')}>Countersign</button>
              ) : ['draft', 'approved', 'sent'].includes(x.status) ? (
                <button type="button" className="secondary" disabled={a.busy} onClick={() => void (async () => { const v = await q.ask({ title: 'Cancel this agreement', fields: [{ name: 'reason', label: 'Reason (recorded)', type: 'textarea', required: true }], confirmLabel: 'Cancel agreement', danger: true }); if (v) await a.run(async () => { await post(`/api/agreements/${x.id}/cancel`, { reason: v.reason }); done(); }, 'Agreement cancelled.'); })()}>Cancel</button>
              ) : '—'],
            ]} />
            <h4 id={`payment-${e.id}`}>Payments</h4>
            <Table empty="No billing schedule yet. It starts when the client signs." rows={d.installments} cols={[
              ['#', (i) => i.sequence],
              ['Amount', (i) => money(i.amount_minor, i.currency)],
              ['Due', (i) => day(i.due_at)],
              ['Status', (i) => <><Badge v={i.status} />{i.livemode ? null : <> <span className="muted small">test</span></>}</>],
              ['Note', (i) => i.last_reason ?? '—'],
              ['Pay link', (i) => role === 'owner' && ['open', 'expired', 'failed'].includes(i.status) ? (
                <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => {
                  const r = await post<{ url: string; expiresAt: string; rotated: boolean }>(`/api/installments/${i.id}/pay-link`, {});
                  let copied = false;
                  try { await navigator.clipboard.writeText(r.url); copied = true; } catch { copied = false; }
                  setPayLink({ id: i.id, url: r.url, expiresAt: r.expiresAt });
                  a.setMsg({ ok: true, text: `${copied ? 'Pay link copied.' : 'Pay link ready: copy it from the box below.'}${r.rotated ? ' Earlier links for this payment no longer work.' : ''} Send it only to the client.` });
                })}>Copy pay link</button>
              ) : '—'],
            ]} />
            {payLink ? (
              <Field label="Pay link (shown once)" hint={`Expires ${day(payLink.expiresAt)}. Issuing a new link turns this one off.`}>
                <input readOnly value={payLink.url} onFocus={(x) => x.currentTarget.select()} />
              </Field>
            ) : null}
            <p className="muted small">Payments are marked paid only by a signed provider event. A client returning from checkout changes nothing.</p>
            {role === 'owner' && !d.onboarding.length ? (
              <button type="button" className="secondary" disabled={a.busy} onClick={() => void (async () => {
                const paid = d.installments.some((i: any) => i.sequence === 1 && i.status === 'paid');
                const signed = d.agreements.some((x: any) => x.status === 'countersigned');
                const v = await q.ask({
                  title: 'Onboard without the payment gate',
                  body: 'Onboarding will start without the standard checks. Choose each requirement you are waiving: every waiver is recorded separately in the audit log with your reason, and a project can only start when each unmet requirement has one. The accepted proposal and completed onboarding can never be waived.',
                  fields: [
                    { name: 'payment_verified', label: 'Waive: first payment verified', type: 'checkbox', initial: !paid },
                    { name: 'countersigned', label: 'Waive: agreement countersigned', type: 'checkbox', initial: !signed },
                    { name: 'reason', label: 'Reason (at least 5 characters)', type: 'textarea', required: true },
                  ],
                  confirmLabel: 'Authorize',
                });
                if (!v) return;
                const waive = (['payment_verified', 'countersigned'] as const).filter((k) => v[k]);
                if (!waive.length) { a.setMsg({ ok: false, text: 'Choose at least one requirement to waive.' }); return; }
                await a.run(async () => { await post(`/api/engagements/${e.id}/manual-onboarding`, { reason: v.reason, waive }); done(); }, 'Manual onboarding authorized; each waiver was recorded.');
              })()}>Authorize manual onboarding</button>
            ) : null}
          </>
        )}
      </View>
      {d0Accepted(r) ? null : <OptionsBuilder e={e} onSaved={done} />}
{/* The free-form line builder is retired: every proposal is built from the
          catalog (with owner-confirmed overrides, discounts and custom lines).
          Earlier free-form versions still show above, unchanged. */}
      {a.node}
      {q.node}
    </details>
  );
}

const d0Accepted = (r: any) => r.state === 'ready' && r.data.proposals.some((p: any) => p.status === 'accepted');

// ── Meetings ────────────────────────────────────────────────────────────
const REMINDER_LABEL: Record<string, string> = {
  scheduled: 'Scheduled', drafted: 'Drafted, awaiting approval', queued: 'Queued to send', cancelled: 'Cancelled',
  skipped_flag_off: 'Skipped: reminders are off', skipped_no_consent: 'Skipped: opted out of email', skipped_no_contact: 'Skipped: no contact email',
  skipped_demo: 'Skipped: practice client', skipped_stale: 'Skipped: meeting changed', skipped_late: 'Skipped: too late',
};
/** Read-only list of a meeting's reminders (FG-065). */
function Reminders({ rows }: { rows: Array<{ offset_minutes: number; starts_at: string; status: string }> }) {
  if (!rows.length) return <>—</>;
  return (
    <ul className="reminders small" aria-label="Reminders">
      {rows.map((r) => <li key={`${r.starts_at}:${r.offset_minutes}`}>{r.offset_minutes >= 60 ? `${r.offset_minutes / 60} h` : `${r.offset_minutes} min`} before: {REMINDER_LABEL[r.status] ?? r.status}</li>)}
    </ul>
  );
}

export function MeetingsPanel({ e, clientId, contacts, onChange }: { e: any; clientId: string; contacts: any[]; onChange: () => void }) {
  const [r, reload] = useResource<any[]>(`/api/clients/${clientId}/appointments`);
  const a = useAction();
  const q = useAsk();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Denver';
  const [f, setF] = useState({ startsAt: '', durationMinutes: 30 });
  const done = () => { reload(); onChange(); };
  const book = (ev: FormEvent) => {
    ev.preventDefault();
    void a.run(async () => {
      const r = await post(`/api/engagements/${e.id}/appointments`, { startsAt: new Date(f.startsAt).toISOString(), durationMinutes: f.durationMinutes, timezone: tz, contactId: e.primary_contact_id ?? contacts[0]?.id ?? null, idempotencyKey: key() });
      done();
      return r;
    }, (r: any) => r?.status === 'reserved'
      ? 'Meeting held. It is confirmed when the calendar accepts it.'
      : 'Meeting saved as confirmed in the CRM. Calendar integration is off, so no invite was sent.');
  };
  return (
    <details className="panel" aria-label="Meetings">
      <summary>Meetings</summary>
      <View r={r} retry={reload}>
        {(rows) => <Table empty="No meetings yet." rows={rows.filter((x) => x.engagement_id === e.id)} cols={[
          ['When', (x) => when(x.starts_at, x.timezone)],
          ['Timezone', (x) => x.timezone],
          ['Status', (x) => <><Badge v={x.status} />{x.status === 'failed' && x.last_error ? <><br /><span className="muted">{x.last_error}</span></> : null}</>],
          ['Meet', (x) => x.conference_url ? <a href={x.conference_url} target="_blank" rel="noreferrer noopener">Join link</a> : x.conference_status === 'pending' ? 'Creating…' : x.conference_status === 'failed' ? 'Add one by hand' : '—'],
          ['Outcome', (x) => x.outcome ?? '—'],
          ['Reminders', (x) => <Reminders rows={x.reminders ?? []} />],
          ['Action', (x) => ['requested', 'reserved', 'confirmed'].includes(x.status) ? (
            <div className="row wrap">
              <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/appointments/${x.id}/calendar-link`, {}); done(); }, 'Calendar link drafted. It is not sent until someone approves it.')}>Draft calendar link</button>
              <button type="button" className="secondary" disabled={a.busy} onClick={() => void (async () => { const v = await q.ask({ title: 'Reschedule meeting', fields: [{ name: 'startsAt', label: 'New start (your local time)', type: 'datetime-local', required: true }, { name: 'durationMinutes', label: 'Length (minutes)', type: 'number', required: true, min: 10, max: 120, initial: minutesBetween(x.starts_at, x.ends_at) }], confirmLabel: 'Reschedule' }); if (v) await a.run(async () => { await post(`/api/appointments/${x.id}/reschedule`, { startsAt: new Date(String(v.startsAt)).toISOString(), durationMinutes: Number(v.durationMinutes), timezone: x.timezone, idempotencyKey: key() }); done(); }, 'Rescheduled.'); })()}>Reschedule</button>
              <button type="button" className="secondary" disabled={a.busy} onClick={() => void (async () => { const v = await q.ask({ title: 'Cancel meeting', fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }], confirmLabel: 'Cancel meeting', danger: true }); if (v) await a.run(async () => { await post(`/api/appointments/${x.id}/cancel`, { reason: v.reason }); done(); }, 'Cancelled.'); })()}>Cancel</button>
              <button type="button" disabled={a.busy} onClick={() => void (async () => { const v = await q.ask({ title: 'Record outcome', fields: [{ name: 'attended', label: 'The client attended', type: 'checkbox', initial: true }, { name: 'outcome', label: 'Outcome and notes', type: 'textarea', required: true }], confirmLabel: 'Save outcome' }); if (v) await a.run(async () => { await post(`/api/appointments/${x.id}/outcome`, { attended: Boolean(v.attended), outcome: v.outcome }); done(); }, 'Outcome recorded.'); })()}>Record outcome</button>
            </div>
          ) : '—'],
        ]} />}
      </View>
      <OfferTimes e={e} contactId={e.primary_contact_id ?? contacts[0]?.id ?? null} onBooked={done} />
      <form className="row wrap" onSubmit={book}>
        <Field label={`Start (${tz})`}><input required type="datetime-local" value={f.startsAt} onChange={(x) => setF({ ...f, startsAt: x.target.value })} /></Field>
        <Field label="Minutes"><input type="number" min={10} max={120} value={f.durationMinutes} onChange={(x) => setF({ ...f, durationMinutes: Number(x.target.value) })} /></Field>
        <button type="submit" disabled={a.busy}>Request meeting</button>
      </form>
      {a.node}
      {q.node}
    </details>
  );
}

/** Two times checked against the organizer's calendar just now and held
 *  for the client (issue #20). Booking one releases the other. */
function OfferTimes({ e, contactId, onBooked }: { e: any; contactId: string | null; onBooked: () => void }) {
  const [r, reload] = useResource<any[]>(`/api/engagements/${e.id}/holds`);
  const a = useAction();
  // Call length for this offer; the server default is OPS_SCHEDULE_MEETING_MINUTES (1 hour).
  const [minutes, setMinutes] = useState(60);
  return (
    <div className="stack" aria-label="Offered times">
      <h4>Offered times</h4>
      <View r={r} retry={reload}>
        {(holds) => holds.length === 0 ? <p className="muted">No times held. Offer two to send the client.</p> : (
          <ul className="stack">
            {holds.map((x) => (
              <li key={x.id} className="row wrap">
                <span>{x.label}</span>
                <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { const res = await post(`/api/holds/${x.id}/book`, { contactId, idempotencyKey: key() }); reload(); onBooked(); return res; }, (res: any) => res?.status === 'reserved' ? 'Booked. It is confirmed when the calendar accepts it.' : 'Booked in the CRM. Calendar booking is off, so no invite was sent.')}>Book this time</button>
                <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/offers/${x.offer_id}/release`, {}); reload(); }, 'Released.')}>Release</button>
              </li>
            ))}
          </ul>
        )}
      </View>
      <div className="row wrap">
        <Field label="Call length">
          <select value={minutes} onChange={(x) => setMinutes(Number(x.target.value))}>
            {[[30, '30 minutes'], [60, '1 hour'], [90, '1.5 hours'], [120, '2 hours']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/engagements/${e.id}/offer`, { minutes }); reload(); }, 'Two times held. Share them with the client; nothing was sent.')}>Offer two times</button>
      </div>
      {a.node}
    </div>
  );
}

/** Start the one scaling project for an engagement (idempotent). */
export function StartProject({ e, go }: { e: any; go: (r: string) => void }) {
  const a = useAction();
  return (
    <>
      <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { const p = await post<{ id: string }>(`/api/engagements/${e.id}/project`, {}); go(`/projects/${p.id}`); })}>Open scaling project</button>
      {a.node}
    </>
  );
}

// ── Plan revisions ──────────────────────────────────────────────────────
export function PlanRevision({ projectId, latest, onDone }: { projectId: string; latest: any | null; onDone: () => void }) {
  const a = useAction();
  const ms = (latest?.milestones ?? []) as any[];
  const [f, setF] = useState(() => ({
    objectives: (latest?.objectives ?? []).join('\n'),
    strategy: latest?.strategy ?? '',
    milestones: ms.map((m) => `${m.key} | ${m.title}${m.depends_on?.length ? ` | ${m.depends_on.join(',')}` : ''}`).join('\n'),
    change: '',
  }));
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    void a.run(async () => {
      const milestones = lines(f.milestones).map((l) => {
        const [k, t, deps] = l.split('|').map((x) => x.trim());
        const prev = ms.find((m) => m.key === k);
        return { key: k, title: t || k, dueAt: prev?.due_at ?? null, ownerMembershipId: prev?.owner_membership_id ?? null, budgetMinor: prev?.budget_minor ?? null, dependsOn: deps ? deps.split(',').map((x) => x.trim()).filter(Boolean) : [] };
      });
      await post(`/api/projects/${projectId}/plan`, {
        basedOnVersion: latest?.version ?? 1, objectives: lines(f.objectives), baseline: latest?.baseline ?? {}, targets: latest?.targets ?? [], strategy: f.strategy,
        priorities: latest?.priorities ?? [], deliverables: latest?.deliverables ?? [], budgetMinor: latest?.budget_minor ?? null, milestones, changeSummary: f.change,
      });
      setF({ ...f, change: '' });
      onDone();
    }, 'New plan revision saved as a draft.');
  };
  return (
    <form className="stack" onSubmit={submit} aria-label="Revise the scaling plan">
      <h3>Revise the plan</h3>
      <Field label="Objectives" hint="One per line"><textarea rows={3} value={f.objectives} onChange={(x) => setF({ ...f, objectives: x.target.value })} /></Field>
      <Field label="Strategy"><textarea rows={3} value={f.strategy} onChange={(x) => setF({ ...f, strategy: x.target.value })} /></Field>
      <Field label="Milestones" hint="One per line: key | title | depends-on keys (comma-separated)"><textarea rows={4} value={f.milestones} onChange={(x) => setF({ ...f, milestones: x.target.value })} /></Field>
      <Field label="What changed"><input required value={f.change} onChange={(x) => setF({ ...f, change: x.target.value })} /></Field>
      <button type="submit" disabled={a.busy}>Save revision</button>
      {a.node}
    </form>
  );
}

// ── Recurring service ───────────────────────────────────────────────────
export function ServicePanel({ projectId, role }: { projectId: string; role: Role }) {
  const [r, reload] = useResource<any[]>(`/api/projects/${projectId}/service`);
  const a = useAction();
  const q = useAsk();
  const [f, setF] = useState({ cadence: 'monthly', checklist: 'Review KPIs\nCheck listings and reviews\nSend health summary', anchorDate: todayIn() });
  const manager = role !== 'staff';
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Denver';
  return (
    <section className="card wide" aria-labelledby="pj-s">
      <h2 id="pj-s">Ongoing service</h2>
      <View r={r} retry={reload}>
        {(plans) => plans.length ? plans.map((s) => (
          <div key={s.id} className="stack">
            <p><Badge v={s.status} /> {label(s.cadence)} · {s.timezone}</p>
            <Table empty="No cycles yet." rows={s.cycles} cols={[
              ['#', (c) => c.sequence],
              ['Period', (c) => `${day(c.period_start)} – ${day(c.period_end)}`],
              ['Status', (c) => <Badge v={c.status} />],
              ['Invoice', (c) => c.invoice_ref ?? '—'],
              ['Action', (c) => c.status !== 'completed' && c.status !== 'skipped' ? (
                <button type="button" disabled={a.busy} onClick={() => void (async () => { const v = await q.ask({ title: `Complete cycle ${c.sequence}`, fields: [{ name: 'healthReview', label: 'Health review summary', type: 'textarea', required: true }, { name: 'invoiceRef', label: 'Invoice reference (optional)' }], confirmLabel: 'Complete cycle' }); if (v) await a.run(async () => { await post(`/api/service/${s.id}/cycles/${c.sequence}/complete`, { healthReview: v.healthReview, invoiceRef: v.invoiceRef || null }); reload(); }, 'Cycle completed.'); })()}>Complete</button>
              ) : '—'],
            ]} />
            <div className="row wrap">
              {manager && s.status === 'active' ? <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/service/${s.id}/cycles`, {}); reload(); }, 'Next cycle scheduled.')}>Schedule next cycle</button> : null}
              {manager && s.status === 'active' ? <button type="button" className="secondary" disabled={a.busy} onClick={() => void (async () => { const v = await q.ask({ title: 'Pause service', fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }], confirmLabel: 'Pause' }); if (v) await a.run(async () => { await post(`/api/service/${s.id}/status`, { status: 'paused', reason: v.reason }); reload(); }, 'Service paused.'); })()}>Pause</button> : null}
              {manager && ['pending', 'paused', 'failed'].includes(s.status) ? <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/service/${s.id}/status`, { status: 'active' }); reload(); }, 'Service is active.')}>{s.status === 'pending' ? 'Activate service' : 'Resume'}</button> : null}
              {manager && s.status !== 'cancelled' ? <button type="button" className="danger" disabled={a.busy} onClick={() => void (async () => { const v = await q.ask({ title: 'Cancel service', fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }], confirmLabel: 'Cancel service', danger: true }); if (v) await a.run(async () => { await post(`/api/service/${s.id}/status`, { status: 'cancelled', reason: v.reason }); reload(); }, 'Service cancelled.'); })()}>Cancel service</button> : null}
              <button type="button" className="secondary" disabled={a.busy} onClick={() => void (async () => { const v = await q.ask({ title: 'Open issue', fields: [{ name: 'title', label: 'Issue title', required: true }], confirmLabel: 'Open issue' }); if (v) await a.run(async () => { await post(`/api/service/${s.id}/issues`, { title: v.title, severity: 'medium' }); reload(); }, 'Issue opened.'); })()}>Open issue</button>
            </div>
            {s.issues.length ? <ul className="small">{s.issues.map((i: any) => <li key={i.id}>{i.title} <Badge v={i.status ?? i.severity} /></li>)}</ul> : null}
          </div>
        )) : manager ? (
          <form className="stack" onSubmit={(ev) => { ev.preventDefault(); void a.run(async () => { await post(`/api/projects/${projectId}/service`, { cadence: f.cadence, checklist: lines(f.checklist), timezone: tz, anchorDate: f.anchorDate }); reload(); }, 'Service plan created. Activate it to start scheduling cycles.'); }}>
            <div className="row wrap">
              <Field label="Cadence"><select value={f.cadence} onChange={(x) => setF({ ...f, cadence: x.target.value })}><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option></select></Field>
              <Field label="First period starts"><input type="date" value={f.anchorDate} onChange={(x) => setF({ ...f, anchorDate: x.target.value })} /></Field>
            </div>
            <Field label="Recurring checklist" hint="One item per line"><textarea rows={3} value={f.checklist} onChange={(x) => setF({ ...f, checklist: x.target.value })} /></Field>
            <button type="submit" disabled={a.busy}>Start service plan</button>
          </form>
        ) : <p className="muted">No service plan yet. An owner or manager sets it up.</p>}
      </View>
      {a.node}
      {q.node}
    </section>
  );
}

// ── Agents (owner/manager) ──────────────────────────────────────────────
export function AgentsPanel({ d, owner, onDone }: { d: any; owner: boolean; onDone: () => void }) {
  const a = useAction();
  const q = useAsk();
  const [f, setF] = useState({ roleKey: d.folders[0]?.role_key ?? '', name: '', budget: '20' });
  const [readinessFor, setReadinessFor] = useState<string | null>(null);
  const agents = d.folders.flatMap((x: any) => x.agents.map((ag: any) => ({ ...ag, role_key: x.role_key, sops: x.sops })));
  const accepted = (sops: any[]) => d.evaluations.filter((ev: any) => ev.status === 'passed' && ev.review_decision === 'accepted' && sops.some((s) => s.id === ev.sop_version_id && s.status === 'approved'));
  return (
    <>
      <h3>Agents</h3>
      {!d.flags?.agentActions ? <p className="note warn">Agent actions are switched off for this environment (OPS_FLAG_AGENT_ACTIONS). Agents can be set up but run nothing.</p> : null}
      <Table empty="No agents yet." rows={agents} cols={[
        ['Agent', (ag) => <>{ag.name}<br /><span className="muted small">{ag.role_key}</span></>],
        ['Status', (ag) => <Badge v={ag.status} />],
        ['Budget', (ag) => `${money(ag.spent_minor)} of ${money(ag.budget_minor)}`],
        ['Capabilities', (ag) => d.capabilities.filter((c: any) => c.agent_id === ag.id).map((c: any) => (
          <div key={c.id} className="row">{label(c.capability)} <Badge v={c.status} />{owner && c.status === 'active' ? <button type="button" className="danger" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/agent-capabilities/${c.id}/revoke`, {}); onDone(); }, 'Capability revoked.')}>Revoke</button> : null}</div>
        ))],
        ['Action', (ag) => (
          <div className="row wrap">
            <button type="button" className="secondary" aria-expanded={readinessFor === ag.id} onClick={() => setReadinessFor(readinessFor === ag.id ? null : ag.id)}>Readiness</button>
            {accepted(ag.sops).slice(0, 1).map((ev: any) => (
              <button key={ev.id} type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/agents/${ag.id}/capabilities`, { capability: 'draft_task_output', sopVersionId: ev.sop_version_id, evaluationId: ev.id }); onDone(); }, 'Capability requested. The owner decides in the approval queue.')}>Request drafting capability</button>
            ))}
            {owner && ag.status === 'active' ? <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/agents/${ag.id}/status`, { status: 'paused' }); onDone(); }, 'Agent paused.')}>Pause</button> : null}
            {owner && ag.status === 'paused' ? <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/agents/${ag.id}/status`, { status: 'active' }); onDone(); }, 'Agent resumed.')}>Resume</button> : null}
            {owner && ag.status !== 'revoked' ? <button type="button" className="danger" disabled={a.busy} onClick={() => void (async () => { if (await q.ask({ title: `Revoke ${ag.name}?`, body: 'All of its capabilities stop. This cannot be undone.', confirmLabel: 'Revoke agent', danger: true })) await a.run(async () => { await post(`/api/agents/${ag.id}/status`, { status: 'revoked' }); onDone(); }, 'Agent revoked.'); })()}>Revoke</button> : null}
          </div>
        )],
      ]} />
      {readinessFor ? <Readiness agentId={readinessFor} onClose={() => setReadinessFor(null)} /> : null}
      <PracticalsPanel agents={agents} onDone={onDone} owner={owner} />
      {d.assignments.length ? <p className="small">Assigned:{d.assignments.map((x: any) => `${x.agent_name} → ${x.project_name}`).join('; ')}</p> : null}
      {owner ? (
        <form className="row wrap" onSubmit={(ev) => { ev.preventDefault(); void a.run(async () => { await post('/api/agents', { roleKey: f.roleKey, name: f.name, budgetMinor: Math.round(Number(f.budget) * 100) }); setF({ ...f, name: '' }); onDone(); }, 'Agent created (pending until a capability is approved).'); }}>
          <Field label="Role"><select value={f.roleKey} onChange={(x) => setF({ ...f, roleKey: x.target.value })}>{d.folders.map((x: any) => <option key={x.role_key} value={x.role_key}>{x.title}</option>)}</select></Field>
          <Field label="Agent name"><input required value={f.name} onChange={(x) => setF({ ...f, name: x.target.value })} /></Field>
          <Field label="Budget (USD)"><input type="number" min={0} max={10000} value={f.budget} onChange={(x) => setF({ ...f, budget: x.target.value })} /></Field>
          <button type="submit" disabled={a.busy}>Create agent</button>
        </form>
      ) : null}
      {a.node}
      {q.node}
    </>
  );
}

// ── Readiness: which certification requirements are met (owner/manager) ─
function Readiness({ agentId, onClose }: { agentId: string; onClose: () => void }) {
  const [r] = useResource<any>(`/api/academy/agents/${agentId}/readiness`);
  return (
    <section className="card" aria-labelledby={`rd-${agentId}`}>
      <div className="row wrap"><h3 id={`rd-${agentId}`}>Readiness</h3><button type="button" className="secondary" onClick={onClose}>Close</button></div>
      <View r={r}>
        {(d) => (
          <>
            <p className="small">{d.agent.name} · SOP {d.sop ? `v${d.sop.version} approved` : 'not approved yet'}</p>
            {d.capabilities.length ? d.capabilities.map((c: any) => (
              <div key={c.capability}>
                <h4>{label(c.capability)} {c.certified ? <Badge v="certified" /> : <Badge v="not_certified" />}</h4>
                <ul className="stack">
                  {c.requirements.map((q: any) => <li key={q.key}>{q.met ? 'Met' : 'Missing'}: {q.label}</li>)}
                </ul>
                {c.expiresAt ? <p className="small">Expires {day(c.expiresAt)}</p> : null}
              </div>
            )) : <p className="small">No capability or practical to certify yet.</p>}
            <h4>Profile</h4>
            <ul className="stack">{d.profileChecklist.map((x: any) => <li key={x.key}>{x.met ? 'Set' : 'Missing'}: {label(x.key)}</li>)}</ul>
            <h4>Performance</h4>
            <p className="small">
              Practicals: {d.performance.practicals.passed} passed, {d.performance.practicals.failed} failed, {d.performance.practicals.open} open.
              {' '}Evaluations: {d.performance.evaluations.accepted} accepted, {d.performance.evaluations.rejected} rejected.
              {' '}Cost used: {money(d.performance.costUsedMinor)} of {money(d.performance.budgetMinor)}.
            </p>
          </>
        )}
      </View>
    </section>
  );
}

// ── Practicals: demonstrated execution in a practice project ───────────
function PracticalsPanel({ agents, onDone, owner }: { agents: any[]; onDone: () => void; owner: boolean }) {
  const [r, reload] = useResource<any>('/api/academy/practicals');
  const [open, setOpen] = useState<string | null>(null);
  const a = useAction();
  const live = agents.filter((ag) => ag.status !== 'revoked' && ag.status !== 'paused');
  return (
    <>
      <h3>Practicals</h3>
      <p className="small">An agent is certified only after it does the work in a practice project (nothing is sent, charged or signed) and a person verifies every criterion.</p>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            {owner ? (
              <Toggle checked={!!d.selfVerifyAllowed} disabled={a.busy}
                onChange={(allowed) => { void a.run(async () => { await post('/api/academy/settings/self-verify', { allowed }); reload(); }, allowed ? 'Self-verification is on.' : 'Self-verification is off.'); }}>
                Let me verify my own practice runs while I am the only owner or manager (marked self-verified). Turn off once staff can verify.
              </Toggle>
            ) : null}
            <Table empty="No practicals yet." rows={d.practicals} cols={[
              ['Practical', (p) => <>{p.title}<br /><span className="muted small">{p.key} v{p.version} · {p.capability ? label(p.capability) : p.catalog_code}</span></>],
              ['Status', (p) => <Badge v={p.status} />],
              ['Limit', (p) => `${p.max_attempts} in ${p.window_days} days`],
              ['Start', (p) => p.status === 'approved' && live.length ? (
                <form className="row wrap" onSubmit={(ev) => { ev.preventDefault(); const agentId = (ev.currentTarget.elements.namedItem('agent') as HTMLSelectElement).value; void a.run(async () => { const x = await post<{ id: string }>(`/api/academy/practicals/${p.id}/attempts`, { agentId }); setOpen(x.id); reload(); }, 'Attempt started in the practice project.'); }}>
                  <Field label="Agent"><select name="agent">{live.map((ag) => <option key={ag.id} value={ag.id}>{ag.name}</option>)}</select></Field>
                  <button type="submit" className="secondary" disabled={a.busy}>Start attempt</button>
                </form>
              ) : null],
            ]} />
            <h4>Attempts</h4>
            <Table empty="No attempts yet." rows={d.attempts} cols={[
              ['Agent', (x) => x.agent_name],
              ['Practical', (x) => x.title],
              ['Status', (x) => <Badge v={x.status} />],
              ['Started', (x) => day(x.started_at)],
              ['', (x) => <button type="button" className="secondary" aria-expanded={open === x.id} onClick={() => setOpen(open === x.id ? null : x.id)}>{open === x.id ? 'Hide' : 'Open'}</button>],
            ]} />
          </>
        )}
      </View>
      {open ? <AttemptView id={open} onDone={() => { reload(); onDone(); }} /> : null}
      {a.node}
    </>
  );
}

function AttemptView({ id, onDone }: { id: string; onDone: () => void }) {
  const [r, reload] = useResource<any>(`/api/academy/attempts/${id}`);
  const a = useAction();
  const [ev, setEv] = useState<Record<string, string>>({});
  const [vd, setVd] = useState<Record<string, { passed: boolean; note: string }>>({});
  const done = () => { reload(); onDone(); };
  return (
    <section className="card" aria-labelledby={`at-${id}`}>
      <View r={r} retry={reload}>
        {(d) => {
          const at = d.attempt;
          return (
            <>
              <h3 id={`at-${id}`}>{d.practical.title} — {d.agentName}</h3>
              <p className="small"><Badge v={at.status} /> {at.result ? `Score ${Math.round(Number(at.score) * 100)}%` : null}</p>
              <p>{d.practical.scenario.brief}</p>
              {at.status === 'in_progress' && !at.run_id ? (
                <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { const x = await post<{ status: string; reason?: string | null }>(`/api/academy/attempts/${id}/run`, {}); done(); return x; }, (x) => (x.status === 'proposed' ? 'The agent did the practice task.' : { ok: false, text: x.reason ?? 'The run was refused.' }))}>Run the practice task</button>
              ) : null}
              <h4>Evidence checklist</h4>
              <form className="stack" onSubmit={(e) => { e.preventDefault(); const items = Object.entries(ev).filter(([, v]) => v.trim()).map(([key, ref]) => ({ key, ref })); if (!items.length) return; void a.run(async () => { const x = await post<{ status: string; missing: string[] }>(`/api/academy/attempts/${id}/evidence`, { items }); done(); return x; }, (x) => (x.status === 'submitted' ? 'Evidence complete; ready to verify.' : { ok: false, text: x.missing.join(' ') })); }}>
                {d.practical.evidence_checklist.map((x: any) => (
                  <Field key={x.key} label={x.description} hint={at.evidence[x.key] ? `Recorded: ${at.evidence[x.key].ref}` : 'Not recorded yet'}>
                    <input value={ev[x.key] ?? ''} disabled={!['in_progress', 'submitted'].includes(at.status)} onChange={(e) => setEv({ ...ev, [x.key]: e.target.value })} />
                  </Field>
                ))}
                {['in_progress', 'submitted'].includes(at.status) ? <button type="submit" className="secondary" disabled={a.busy}>Save evidence</button> : null}
              </form>
              {at.auto_checks.length ? <ul className="stack">{at.auto_checks.map((c: any) => <li key={c.key}>{c.passed ? 'Passed' : 'Failed'}: {c.detail}</li>)}</ul> : null}
              <h4>Verification</h4>
              {d.canVerify ? (
                <form className="stack" onSubmit={(e) => { e.preventDefault(); const verdicts = d.practical.pass_criteria.map((c: any) => ({ key: c.key, passed: vd[c.key]?.passed ?? false, note: vd[c.key]?.note || null })); void a.run(async () => { const x = await post<{ result: string; runs?: string[] }>(`/api/academy/attempts/${id}/verify`, { verdicts }); done(); return x; }, (x) => (x.result === 'pass' ? `Verified: passed.${x.runs?.length ? ' The practice run is accepted.' : ''}` : { ok: false, text: `Verified: not passed.${x.runs?.length ? ' The practice run is rejected.' : ''}` })); }}>
                  {d.practical.pass_criteria.map((c: any) => (
                    <fieldset key={c.key}>
                      <legend>{c.description}</legend>
                      <label className="check"><input type="checkbox" checked={vd[c.key]?.passed ?? false} onChange={(e) => setVd({ ...vd, [c.key]: { note: vd[c.key]?.note ?? '', passed: e.target.checked } })} /> Met</label>
                      <Field label="Note"><input value={vd[c.key]?.note ?? ''} onChange={(e) => setVd({ ...vd, [c.key]: { passed: vd[c.key]?.passed ?? false, note: e.target.value } })} /></Field>
                    </fieldset>
                  ))}
                  <button type="submit" disabled={a.busy}>Record verification</button>
                </form>
              ) : at.verdicts.length ? (
                <ul className="stack">{at.verdicts.map((v: any) => <li key={v.key}>{v.passed ? 'Met' : 'Not met'}: {v.key}{v.note ? ` — ${v.note}` : ''}</li>)}</ul>
              ) : <p className="small">Run the task and record every piece of evidence first. Someone other than the person who started the attempt verifies it.</p>}
            </>
          );
        }}
      </View>
      {a.node}
    </section>
  );
}

// ── Project work: new tasks, agent assignment and supervised agent runs ─
export function ProjectWork({ projectId, role, tasks, onDone }: { projectId: string; role: Role; tasks: any[]; onDone: () => void }) {
  const manager = role !== 'staff';
  const [people] = useResource<any[]>(manager ? '/api/team/assignable' : null);
  const [acad, reloadAcad] = useResource<any>(manager ? '/api/academy' : null);
  const a = useAction();
  const [f, setF] = useState({ title: '', assignee: '', evidence: true });
  const agents: any[] = acad.state === 'ready' ? acad.data.folders.flatMap((x: any) => x.agents) : [];
  const onProject = acad.state === 'ready' ? acad.data.assignments.filter((x: any) => x.project_id === projectId) : [];
  const projectAgents = agents.filter((ag) => onProject.some((x: any) => x.agent_id === ag.id));
  const agentTasks = tasks.filter((t) => t.assignee_kind === 'agent' && !['done', 'cancelled'].includes(t.status));
  const add = (ev: FormEvent) => {
    ev.preventDefault();
    const [kind, id] = f.assignee ? f.assignee.split(':') : [];
    void a.run(async () => {
      await post(`/api/projects/${projectId}/tasks`, { title: f.title, evidenceRequired: f.evidence, assignee: kind ? { kind, id } : null });
      setF({ ...f, title: '' });
      onDone();
    }, 'Task added.');
  };
  if (!manager) return null;
  return (
    <section className="card" aria-labelledby="pj-w">
      <h2 id="pj-w">Assign work</h2>
      <form className="stack" onSubmit={add}>
        <Field label="Task"><input required value={f.title} onChange={(x) => setF({ ...f, title: x.target.value })} /></Field>
        <Field label="Assignee">
          <select value={f.assignee} onChange={(x) => setF({ ...f, assignee: x.target.value })}>
            <option value="">Unassigned</option>
            {people.state === 'ready' ? people.data.map((p) => <option key={p.id} value={`membership:${p.id}`}>{p.display_name ?? p.email} ({p.role})</option>) : null}
            {projectAgents.map((ag) => <option key={ag.id} value={`agent:${ag.id}`}>Agent: {ag.name}</option>)}
          </select>
        </Field>
        <Toggle checked={f.evidence} onChange={(v) => setF({ ...f, evidence: v })}>Evidence required to finish</Toggle>
        <button type="submit" disabled={a.busy}>Add task</button>
      </form>
      {agentTasks.length ? (
        <>
          <h3>Agent drafts</h3>
          <ul className="stack">{agentTasks.map((t) => (
            <li key={t.id} className="row wrap">{t.title}
              <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { const r = await post<{ status: string; reason?: string | null }>(`/api/tasks/${t.id}/agent-run`, { agentId: t.assignee_id }); onDone(); return r; }, agentRunMessage)}>Ask agent for a draft</button>
            </li>
          ))}</ul>
        </>
      ) : null}
      {role === 'owner' && agents.length ? (
        <form className="row wrap" onSubmit={(ev) => { ev.preventDefault(); const id = (ev.currentTarget.elements.namedItem('agent') as HTMLSelectElement).value; void a.run(async () => { await post(`/api/agents/${id}/projects`, { projectId, assign: true }); reloadAcad(); }, 'Agent assigned to this project.'); }}>
          <Field label="Give an agent access to this project"><select name="agent">{agents.filter((ag) => ag.status !== 'revoked').map((ag) => <option key={ag.id} value={ag.id}>{ag.name} ({ag.status})</option>)}</select></Field>
          <button type="submit" className="secondary" disabled={a.busy}>Assign agent</button>
        </form>
      ) : null}
      {a.node}
    </section>
  );
}
