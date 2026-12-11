import { useMemo, useState, type FormEvent } from 'react';
import { Badge, Dialog, Field, Table, View, label, money, post, put, useAction, useAsk, useResource, when } from '../lib';
import { Bars, Facts, Fig, PairBars, Panel, PeriodFilter, PeriodNote, Switch, Tabs, ofText, pct, periodQuery, usePeriod, type PeriodValue } from './charts';

// Analytics (master brief §11): Made by Marq, Client growth, AI workforce
// and Profitability. Every figure comes from the server with its
// denominator, period and time zone; anything without a basis is shown as
// "Not available" with the reason. Owner and manager only (the server
// enforces it); Profitability is owner only.

type Role = 'owner' | 'manager' | 'staff' | 'client';
const TABS = [
  { key: 'agency', label: 'Made by Marq' },
  { key: 'growth', label: 'Client growth' },
  { key: 'workforce', label: 'AI workforce' },
  { key: 'profitability', label: 'Profitability' },
];
const usd = (n: number) => money(n, 'usd');
const DIM: Record<string, string> = { acquisition: 'Acquisition', revenue_conversion: 'Revenue conversion', website_ux: 'Website UX', marketing_search: 'Marketing and search', operations: 'Operations' };

export function Analytics({ rest, role }: { rest: string[]; role: Role }) {
  const owner = role === 'owner';
  const tabs = owner ? TABS : TABS.filter((t) => t.key !== 'profitability');
  const tab = tabs.some((t) => t.key === rest[0]) ? rest[0] : rest[0] === 'profitability' ? 'profitability' : 'agency';
  const [period, setPeriod] = usePeriod('30');
  return (
    <div className="an-page">
      <Tabs base="/app/analytics" tabs={tabs} current={tab} />
      {tab !== 'growth' ? <PeriodFilter value={period} onChange={setPeriod} /> : null}
      {tab === 'agency' ? <Agency period={period} owner={owner} />
        : tab === 'growth' ? <Growth />
          : tab === 'workforce' ? <Workforce period={period} />
            : <Profitability period={period} />}
    </div>
  );
}

// ── Made by Marq ─────────────────────────────────────────────────────────
const BREAKDOWNS: Array<[string, string]> = [['industry', 'Industry'], ['territory', 'Territory'], ['pitch', 'Pitch'], ['person', 'Person'], ['service', 'Service']];

function Agency({ period, owner }: { period: PeriodValue; owner: boolean }) {
  const [r, reload] = useResource<any>(`/api/analytics/agency?${periodQuery(period)}`);
  const [by, setBy] = useState('industry');
  return (
    <View r={r} retry={reload}>
      {(d) => (
        <div className="an-grid">
          <Panel title="Sales funnel" wide support={<>Businesses first called in the period, and how far each has got since. A later stage counts the earlier ones. {d.calls} calls in total.</>}>
            <PeriodNote period={d.period} extra={<>Definitions: metric dictionary {d.metricsVersion}.</>} />
            {d.source === 'unavailable' ? <p className="an-empty">Not available: the calling tables are not installed in this environment yet.</p> : (
              <Bars caption="Businesses reaching each stage" columns={['Stage', 'Businesses']} empty="No calls in this period. Calls are recorded in Outreach → Calling."
                rows={d.funnel.dialed ? [
                  { label: 'Dialed', value: d.funnel.dialed, display: String(d.funnel.dialed) },
                  { label: 'Conversation', value: d.funnel.conversation, display: String(d.funnel.conversation), note: pct(d.rates.contact) },
                  { label: 'Interested', value: d.funnel.interested, display: String(d.funnel.interested), note: pct(d.rates.interest) },
                  { label: 'Meeting', value: d.funnel.meeting, display: String(d.funnel.meeting), note: pct(d.rates.meeting) },
                  { label: 'Closed', value: d.funnel.closed, display: String(d.funnel.closed), note: pct(d.rates.meeting_to_close) },
                ] : []} />
            )}
          </Panel>

          <Panel title="Conversion rates" support="Each rate names what it is divided by. A rate with nothing to divide by is shown as —, never 0%.">
            <Facts rows={[
              ['Contact rate', pct(d.rates.contact), ofText(d.rates.contact)],
              ['Interest rate', pct(d.rates.interest), ofText(d.rates.interest)],
              ['Meeting rate', pct(d.rates.meeting), ofText(d.rates.meeting)],
              ['Meeting to close', pct(d.rates.meeting_to_close), ofText(d.rates.meeting_to_close)],
              ['Overall', pct(d.rates.overall), ofText(d.rates.overall)],
            ]} />
          </Panel>

          <Panel title="Revenue and acquisition cost" support={<>Cash collected from the ledger ({d.revenue.reportedMode === 'live' ? 'live payments' : 'test payments; live totals start when live payments are on'}).</>}>
            <Facts rows={[
              ['Cash collected', usd(d.revenue.collected.net_minor), `${usd(d.revenue.collected.payments_minor)} paid, ${usd(d.revenue.collected.refunds_minor)} refunded`],
              ['New paying clients', String(d.revenue.newPayingClients), 'First payment in the period'],
              ['Acquisition spend', owner ? (d.revenue.acquisitionSpendMinor === null ? <span className="an-na">None recorded</span> : usd(d.revenue.acquisitionSpendMinor)) : <span className="an-na">Owner only</span>],
              ['Customer acquisition cost', <Fig key="cac" f={d.revenue.cac} fmt={usd} />, d.revenue.commissionsMinor ? `(Acquisition spend + ${usd(d.revenue.commissionsMinor)} commissions) ÷ new paying clients` : '(Acquisition spend + earned commissions) ÷ new paying clients'],
            ]} />
          </Panel>

          <Panel title="Conversion by group" wide support={d.caution}>
            <div className="an-picker" role="group" aria-label="Group by">
              {BREAKDOWNS.map(([k, l]) => <button key={k} type="button" aria-pressed={by === k} onClick={() => setBy(k)}>{l}</button>)}
            </div>
            <Bars caption={`Meetings per business dialed, by ${label(by)}`} columns={[label(by), 'Meetings per business dialed']} empty="No calls in this period."
              rows={d.breakdowns[by].map((g: any) => ({ label: g.key, value: g.dialed ? g.meeting / g.dialed : 0, display: g.dialed ? `${Math.round((g.meeting / g.dialed) * 1000) / 10}%` : '—', note: `${g.meeting} of ${g.dialed}` }))} />
            <Table empty="No calls in this period." rows={d.breakdowns[by]} cols={[
              [BREAKDOWNS.find((b) => b[0] === by)![1], (g) => g.key], ['Dialed', (g) => g.dialed], ['Conversations', (g) => g.conversation], ['Interested', (g) => g.interested],
              ['Meetings', (g) => g.meeting], ['Closed', (g) => g.closed], ['Overall', (g) => pct(g.rates.overall)],
            ]} />
          </Panel>

          <Panel title="Acquisition channels" support="Leads received in the period by first-touch channel (else intake source), and how many became clients.">
            <Bars caption="Leads by channel" columns={['Channel', 'Leads']} empty="No leads received in this period."
              rows={d.channels.map((c: any) => ({ label: label(c.source), value: c.leads, display: String(c.leads), note: `${c.converted} converted (${pct(c.conversion)})` }))} />
          </Panel>

          {d.speedToLead ? <SpeedToLead s={d.speedToLead} /> : null}

          <Panel title="Recommendations" support="Only from this period’s data, each with its evidence. Groups need at least 20 businesses dialed before they are compared.">
            {d.recommendations.length ? (
              <ul className="an-list">{d.recommendations.map((x: any) => <li key={x.kind}><strong>{x.text}</strong><span className="an-sub">{x.evidence}</span></li>)}</ul>
            ) : <p className="an-empty">No recommendation yet: there is not enough data in this period to support one.</p>}
          </Panel>

          <Lifecycle period={period} owner={owner} />
        </div>
      )}
    </View>
  );
}

/** Seconds as a short duration; null (nothing to measure) is "—". */
function duration(sec: number | null): string {
  if (sec === null || sec === undefined) return '—';
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.round(sec / 6) / 10} min`;
  if (sec < 86_400) return `${Math.round(sec / 360) / 10} h`;
  return `${Math.round(sec / 8640) / 10} days`;
}

/** Speed to lead (MB-8.9): lead created → first recorded contact attempt. */
function SpeedToLead({ s }: { s: any }) {
  const o = s.overall;
  return (
    <Panel title="Speed to lead" wide support={<>Time from a lead’s creation (website inquiry, intake, manual lead or LIE prospect) to its first recorded contact attempt, for leads created in the period. Leads not contacted yet are counted, not timed. Quality is the qualification outcome (converted or qualified vs disqualified or opted out). LIE prospects from discovery runs are listed by channel but left out of the headline figures. Target: within {s.targetSeconds / 60} minutes.</>}>
      <Facts rows={[
        ['Median', duration(o.medianSeconds), `${o.contacted} of ${o.leads} leads contacted`],
        ['90th percentile', duration(o.p90Seconds), '9 in 10 contacted leads were reached this fast or faster'],
        ['Within 5 minutes', pct(o.within5Minutes), ofText(o.within5Minutes)],
        ['Not contacted yet', String(o.notContacted), 'No recorded attempt'],
        ...(o.missedRate ? [
          ['Missed inquiries', String(o.missed), `${pct(o.missedRate)} of leads had no recorded response within ${s.targetSeconds / 60} minutes; ${o.missedAfterHours} of the ${o.afterHours} that arrived outside working hours were missed`] as [string, string, string],
          ['Booking rate', pct(o.bookingRate), ofText(o.bookingRate)] as [string, string, string],
          ['Lead quality', pct(o.quality.rate), `${o.quality.qualified} qualified, ${o.quality.disqualified} disqualified, ${o.quality.unknown} without a qualification outcome`] as [string, string, string],
        ] : []),
      ]} />
      {o.stages ? (
        <Facts rows={[
          ['Inquiry → in CRM (median)', duration(o.stages.receivedToCrm), 'Form received to the lead record'],
          ['In CRM → notification sent', duration(o.stages.crmToNotified), 'In-app notification to owners and managers'],
          ['Notification → first authorized response', duration(o.stages.notifiedToResponse), 'Recorded attempt, released message or call'],
          ['First response → booking', duration(o.stages.responseToBooking), 'Appointment reserved, confirmed or held'],
        ]} />
      ) : null}
      <Bars caption="Median time to first contact by channel" columns={['Channel', 'Median']} empty="No leads created in this period."
        rows={s.byChannel.map((g: any) => ({ label: label(g.channel), value: g.medianSeconds ?? 0, display: duration(g.medianSeconds), note: `${g.contacted} of ${g.leads} contacted` }))} />
      <Table empty="No leads created in this period." rows={s.byChannel} cols={[
        ['Channel', (g) => label(g.channel)], ['Contacted', (g) => `${g.contacted} of ${g.leads}`], ['Not contacted yet', (g) => g.notContacted],
        ['Median', (g) => duration(g.medianSeconds)], ['90th percentile', (g) => duration(g.p90Seconds)], ['Within 5 minutes', (g) => pct(g.within5Minutes)],
        ['Missed', (g) => g.missed ?? '—'], ['Booked', (g) => (g.bookingRate ? `${g.booked} (${pct(g.bookingRate)})` : '—')], ['Quality', (g) => (g.quality ? pct(g.quality.rate) : '—')],
      ]} />
    </Panel>
  );
}

/** The earlier Analytics screen (lifecycle funnel, lead sources, queue and
 *  reconciliation health, replay of failed jobs), kept as it was. */
function Lifecycle({ period, owner }: { period: PeriodValue; owner: boolean }) {
  const [demo, setDemo] = useState(false);
  const op = useAction();
  // Computed once per period choice, so the request path is stable between renders.
  const span = useMemo(() => lifecycleRange(period), [period]);
  const [r, reload] = useResource<any>(`/api/analytics?${span}${demo ? '&includeDemo=true' : ''}`);
  return (
    <Panel title="Client lifecycle and operations" wide support="Engagements opened in the period and the stages they have entered since; background jobs and payment events that need attention.">
      <Switch checked={demo} label="Include practice data" onChange={setDemo} />
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <Bars caption={`${d.funnel.cohort} engagements opened in the period: how many entered each stage`} columns={['Stage', 'Engagements']} empty="No engagement was opened in this period."
              rows={d.funnel.cohort ? d.funnel.stages.map((s: any) => ({ label: label(s.stage), value: s.engagements, display: String(s.engagements), note: pct(s.rate === null ? null : { rate: Math.round(s.rate * 1000) / 10 }) })) : []} />
            <Facts rows={[
              ['Queue pending', d.operations.queue.pending], ['Retrying', d.operations.queue.retrying], ['Dead-lettered', d.operations.queue.dead],
              ['Oldest pending job', d.operations.queue.oldest_s == null ? '—' : `${Math.round(d.operations.queue.oldest_s / 60)} min`],
              ['Webhooks unprocessed / rejected (30 days)', `${d.operations.receipts.unprocessed} / ${d.operations.receipts.rejected}`],
              ['Needs reconciliation', d.operations.receipts.reconcile],
            ]} />
            <h3>Dead-lettered jobs</h3>
            <Table empty="No failed jobs." rows={d.operations.deadJobs} cols={[
              ['Job', (j) => label(j.kind)], ['Attempts', (j) => j.attempts], ['Last error', (j) => j.last_error ?? '—'], ['Created', (j) => when(j.created_at)],
              ['Action', (j) => owner ? <button type="button" className="secondary sm" disabled={op.busy} onClick={() => void op.run(async () => { await post(`/api/outbox/${j.id}/replay`, {}); reload(); }, 'Job queued again.')}>Replay</button> : '—'],
            ]} />
            <h3>Payment events needing reconciliation</h3>
            <Table empty="Nothing to reconcile." rows={d.operations.reconciliation} cols={[
              ['Provider', (x) => x.provider], ['Event', (x) => x.kind], ['Reason', (x) => x.outcome_reason ?? '—'], ['Received', (x) => when(x.received_at)],
            ]} />
            {op.node}
          </>
        )}
      </View>
    </Panel>
  );
}
function lifecycleRange(p: PeriodValue) {
  const end = p.days === 'custom' ? new Date(`${p.to}T23:59:59`) : new Date();
  const start = p.days === 'custom' ? new Date(`${p.from}T00:00:00`) : new Date(Date.now() - (Number(p.days) - 1) * 86_400_000);
  start.setHours(0, 0, 0, 0);
  return `from=${encodeURIComponent(start.toISOString())}&to=${encodeURIComponent(new Date(end.getTime() + 1000).toISOString())}`;
}

// ── Client growth ───────────────────────────────────────────────────────
function Growth() {
  const [r, reload] = useResource<any>('/api/analytics/growth');
  const [pick, setPick] = useState<string | null>(null);
  return (
    <View r={r} retry={reload}>
      {(d) => (
        <div className="an-grid">
          <Panel title="Portfolio" wide support="Growth score 0–100 per active client, from measured evidence only. Missing evidence lowers confidence, not the score; dimensions outside the purchased scope are left out.">
            <p className="an-note">Weights before scope: acquisition {d.weights.acquisition}, revenue conversion {d.weights.revenue_conversion}, website UX {d.weights.website_ux}, marketing and search {d.weights.marketing_search}, operations {d.weights.operations}. Metric dictionary {d.metricsVersion}.</p>
            <Bars caption="Growth score by client (confidence in brackets)" columns={['Client', 'Score']} empty="No active client yet. Clients appear here once they are active or have a billing schedule."
              rows={d.clients.filter((c: any) => c.score !== null).map((c: any) => ({ label: c.name, value: c.score, display: String(c.score), note: `${c.confidence_label} confidence` }))} />
            {d.clients.some((c: any) => c.score === null) ? (
              <p className="an-note">Not available yet (no measured evidence): {d.clients.filter((c: any) => c.score === null).map((c: any) => c.name).join(', ')}.</p>
            ) : null}
            {d.clients.length ? (
              <div className="an-picker" role="group" aria-label="Open a client">
                {d.clients.map((c: any) => <button key={c.id} type="button" aria-pressed={pick === c.id} onClick={() => setPick(c.id)}>{c.name}</button>)}
              </div>
            ) : null}
          </Panel>
          {pick ? <GrowthClient key={pick} id={pick} onChange={reload} /> : null}
        </div>
      )}
    </View>
  );
}

function GrowthClient({ id, onChange }: { id: string; onChange: () => void }) {
  const [r, reload] = useResource<any>(`/api/analytics/growth/clients/${id}`);
  const a = useAction();
  const ask = useAsk();
  const [adding, setAdding] = useState(false);
  const done = () => { reload(); onChange(); };
  return (
    <View r={r} retry={reload}>
      {(d) => (
        <>
          <Panel title={d.client.name} support="Score, confidence and the evidence behind each dimension.">
            <Facts rows={[
              ['Growth score', d.score === null ? <span className="an-na">Not available</span> : `${d.score} / 100`, d.reason],
              ['Confidence', `${label(d.confidence_label)} (${Math.round(d.confidence * 100)}% of applicable weight measured)`],
              ['Bottleneck', d.bottleneck ? DIM[d.bottleneck] : '—', d.bottleneck ? 'Lowest measured dimension. A Growth Manager delegates the improvement in Task Desk.' : undefined],
              ['Missing evidence', d.missing.length ? d.missing.map((x: string) => DIM[x]).join(', ') : 'None'],
            ]} />
            {d.bottleneck ? <p className="an-note"><a href="/app/taskdesk">Open Task Desk to delegate the improvement</a></p> : null}
            <Bars caption="Score by dimension (weight after scope)" columns={['Dimension', 'Score']} empty="No dimension is measured yet."
              rows={d.dimensions.filter((x: any) => x.applicable && x.score !== null).map((x: any) => ({ label: DIM[x.dimension], value: x.score, display: String(x.score), note: `weight ${x.weight}%` }))} />
          </Panel>
          <Panel title="Purchased scope" support="Switch off a dimension the client did not buy. It is then excluded from the score.">
            <div className="an-form">
              {d.dimensions.map((x: any) => (
                <Switch key={x.dimension} checked={x.applicable} label={DIM[x.dimension]} disabled={a.busy} onChange={(on) => void (async () => {
                  let reason: string | null = null;
                  if (!on) {
                    const v = await ask.ask({ title: `Exclude ${DIM[x.dimension]}`, body: 'It will no longer count toward this client’s score.', fields: [{ name: 'reason', label: 'Why it does not apply', type: 'textarea', required: true }], confirmLabel: 'Exclude' });
                    if (!v) return;
                    reason = String(v.reason);
                  }
                  await a.run(async () => { await put(`/api/analytics/growth/clients/${id}/scope`, { dimension: x.dimension, applicable: on, reason }); done(); }, on ? 'Dimension included.' : 'Dimension excluded.');
                })()} />
              ))}
            </div>
            {a.node}
          </Panel>
          <Panel title="Evidence" wide support="Each metric has a baseline, a target and a source. Readings are dated, carry their evidence and are never overwritten.">
            <Table empty="No metric yet. Add one with its baseline and target." rows={d.metrics} cols={[
              ['Metric', (m) => <>{m.label}<span className="an-sub">{DIM[m.dimension]} · {m.source}</span></>],
              ['Baseline', (m) => `${m.baseline_value} ${m.unit}`], ['Current', (m) => m.current_value === null ? <span className="an-na">No reading</span> : <>{m.current_value} {m.unit}<span className="an-sub">{m.current_on} · {m.evidence}</span></>],
              ['Target', (m) => `${m.target_value} ${m.unit}`], ['Progress', (m) => m.progress === null ? '—' : `${m.progress}%`],
              ['', (m) => (
                <div className="an-actions">
                  <button type="button" className="secondary sm" aria-label={`Add a reading: ${m.label}`} disabled={a.busy} onClick={() => void (async () => {
                    const v = await ask.ask({ title: `Reading: ${m.label}`, fields: [
                      { name: 'value', label: `Value (${m.unit})`, type: 'number', required: true }, { name: 'measuredOn', label: 'Measured on (YYYY-MM-DD)', required: true, initial: new Date().toISOString().slice(0, 10) },
                      { name: 'evidence', label: 'Evidence (where the number comes from)', type: 'textarea', required: true }], confirmLabel: 'Save reading' });
                    if (v) await a.run(async () => { await post(`/api/analytics/growth/metrics/${m.id}/readings`, v); done(); }, 'Reading saved.');
                  })()}>Add reading</button>
                  <button type="button" className="secondary sm" aria-label={`Archive: ${m.label}`} disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/analytics/growth/metrics/${m.id}/archive`, {}); done(); }, 'Metric archived.')}>Archive</button>
                </div>
              )],
            ]} />
            <div className="an-actions"><button type="button" onClick={() => setAdding(true)}>Add metric</button></div>
            <NewMetric open={adding} clientId={id} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); done(); }} />
            {ask.node}
          </Panel>
        </>
      )}
    </View>
  );
}

function NewMetric({ open, clientId, onClose, onSaved }: { open: boolean; clientId: string; onClose: () => void; onSaved: () => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({ dimension: 'acquisition', label: '', unit: '', baselineValue: '', baselineOn: today, targetValue: '', targetOn: '', source: '' });
  const a = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      await post(`/api/analytics/growth/clients/${clientId}/metrics`, { ...f, baselineValue: Number(f.baselineValue), targetValue: Number(f.targetValue), targetOn: f.targetOn || null });
      onSaved();
    });
  };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Dialog open={open} title="Add a growth metric" onClose={onClose}>
      <form className="an-form two" onSubmit={submit}>
        <Field label="Dimension"><select value={f.dimension} onChange={set('dimension')}>{Object.entries(DIM).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Metric (for example, qualified leads per month)"><input required maxLength={120} value={f.label} onChange={set('label')} /></Field>
        <Field label="Unit"><input required maxLength={40} value={f.unit} onChange={set('unit')} /></Field>
        <Field label="Source of the numbers"><input required maxLength={300} value={f.source} onChange={set('source')} /></Field>
        <Field label="Baseline value"><input required type="number" step="any" value={f.baselineValue} onChange={set('baselineValue')} /></Field>
        <Field label="Baseline date"><input required type="date" value={f.baselineOn} onChange={set('baselineOn')} /></Field>
        <Field label="Target value" hint="Lower than the baseline when lower is better."><input required type="number" step="any" value={f.targetValue} onChange={set('targetValue')} /></Field>
        <Field label="Target date (optional)"><input type="date" value={f.targetOn} onChange={set('targetOn')} /></Field>
        <div className="an-actions full"><button type="submit" disabled={a.busy}>Save metric</button><button type="button" className="secondary" onClick={onClose}>Cancel</button></div>
        <div className="full">{a.node}</div>
      </form>
    </Dialog>
  );
}

// ── AI workforce ────────────────────────────────────────────────────────
function Workforce({ period }: { period: PeriodValue }) {
  const [r, reload] = useResource<any>(`/api/analytics/workforce?${periodQuery(period)}`);
  const [agent, setAgent] = useState<string | null>(null);
  return (
    <View r={r} retry={reload}>
      {(d) => {
        const t = d.totals;
        const sel = d.agents.find((x: any) => x.id === agent) ?? null;
        return (
          <div className="an-grid">
            <Panel title="Workforce quality" support={<>Agent runs started in the period. A task is verified when a person accepts the agent’s draft.</>}>
              <PeriodNote period={d.period} />
              <Facts rows={[
                ['Verified tasks', String(t.verified), `${t.drafts} drafts from ${t.runs} runs; ${t.awaiting_review} awaiting review`],
                ['First-pass acceptance', pct(t.first_pass), ofText(t.first_pass)],
                ['Human corrections', String(t.corrected), `${pct(t.correction_rate)} of drafts reviewed`],
                ['Reliability', pct(t.reliability), `${ofText(t.reliability)} did not fail; ${t.refused} refused by safety gates`],
                ['Median time to verification', <Fig key="h" f={t.median_hours_to_verify} fmt={(n) => `${n} h`} />],
                ['Cost per verified task', <Fig key="c" f={t.cost_per_verified} fmt={usd} />, `${usd(t.cost_minor)} recorded in total`],
                ['Build / test / monitor split', <Fig key="a" f={d.allocation} fmt={String} />],
              ]} />
              <p className="an-note">{d.costNote}</p>
            </Panel>
            <Panel title="Improvement loop" support="How a weakness becomes better work. Training and certification happen in the Academy (the same Academy as Team).">
              <ol className="an-list">{d.loop.map((s: string) => <li key={s}>{s}</li>)}</ol>
              <p className="an-note"><a href={d.academy}>Open the Academy in Team</a></p>
            </Panel>
            <Panel title="By agent" wide support="First-pass acceptance per agent. Open an agent for its detail and any weakness found.">
              <Bars caption="First-pass acceptance by agent" columns={['Agent', 'First-pass acceptance']} empty="No agents yet. Agents are set up in Team → Academy."
                rows={d.agents.filter((x: any) => x.first_pass.rate !== null).map((x: any) => ({ label: x.name, value: x.first_pass.rate, display: pct(x.first_pass), note: ofText(x.first_pass) }))} />
              {d.agents.length ? (
                <div className="an-picker" role="group" aria-label="Open an agent">
                  {d.agents.map((x: any) => <button key={x.id} type="button" aria-pressed={agent === x.id} onClick={() => setAgent(x.id)}>{x.name}</button>)}
                </div>
              ) : null}
              {sel ? (
                <>
                  <h3>{sel.name} <Badge v={sel.status} /></h3>
                  <Facts rows={[
                    ['Runs', String(sel.runs), `${sel.drafts} drafts, ${sel.refused} refused, ${sel.failed} failed`],
                    ['Verified tasks', String(sel.verified)], ['First-pass acceptance', pct(sel.first_pass), ofText(sel.first_pass)],
                    ['Human corrections', String(sel.corrected)], ['Reliability', pct(sel.reliability), ofText(sel.reliability)],
                    ['Cost per verified task', <Fig key="c" f={sel.cost_per_verified} fmt={usd} />],
                    ['Active capabilities', String(sel.capabilities)],
                    ['Latest evaluation', sel.last_eval_status ? `${label(sel.last_eval_status)}${sel.last_eval_score !== null ? ` (${Math.round(sel.last_eval_score * 100)}%)` : ''}` : '—'],
                  ]} />
                  {sel.weaknesses.length ? (
                    <p className="an-warn">{sel.weaknesses.join(' ')} Investigate the runs, then train and re-evaluate in the <a href={d.academy}>Academy</a>.</p>
                  ) : <p className="an-note">No weakness detected in this period.</p>}
                </>
              ) : null}
            </Panel>
          </div>
        );
      }}
    </View>
  );
}

// ── Profitability (owner only) ──────────────────────────────────────────
function Profitability({ period }: { period: PeriodValue }) {
  const [r, reload] = useResource<any>(`/api/analytics/profitability?${periodQuery(period)}`);
  const [by, setBy] = useState<'byClient' | 'byService' | 'byChannel'>('byClient');
  return (
    <View r={r} retry={reload}>
      {(d) => (
        <div className="an-grid">
          <Panel title="Revenue and cash" support={d.recognizedRevenue.basis}>
            <PeriodNote period={d.period} extra={d.reportedMode === 'live' ? 'Live payments.' : 'Test payments; live totals start when live payments are on.'} />
            <PairBars caption="Recognized revenue and collected cash in the period" series={['Recognized revenue', 'Collected cash']}
              rows={[{ label: 'This period', a: d.recognizedRevenue.total_minor, b: d.collectedCash.net_minor, fa: usd(d.recognizedRevenue.total_minor), fb: usd(d.collectedCash.net_minor) }]} />
            <Facts rows={[
              ['Recognized revenue', usd(d.recognizedRevenue.total_minor)],
              ['Collected cash (ledger)', usd(d.collectedCash.net_minor), `${d.collectedCash.entries} ledger entries`],
              ['Timing difference', usd(d.timingDifference_minor), 'Recognized minus collected'],
            ]} />
          </Panel>
          <Panel title="Operating profit before tax" support="Recognized revenue less recorded expenses and payment processing fees. Client ad funds are left out.">
            <Facts rows={[
              ['Operating profit before tax', usd(d.operatingProfitBeforeTax.value)],
              ['Cash basis', usd(d.operatingProfitBeforeTax.cash_basis), 'Collected cash less the same expenses'],
              ['Expenses', usd(d.expenses.total_minor), `${usd(d.expenses.recorded_minor)} recorded, ${usd(d.expenses.provider_fees_minor)} processing fees`],
              ['Client ad funds (kept separate)', usd(d.clientAdFunds.total_minor), d.clientAdFunds.note],
              ['Agent runs in the ledger', usd(d.expenses.agentRunsLedger.minor), d.expenses.agentRunsLedger.note],
            ]} />
            {d.warnings.map((w: string) => <p key={w} className="an-warn">{w}</p>)}
          </Panel>
          <Panel title="Expenses by category" support="Recorded in Billing → Expenses.">
            <Bars caption="Expenses in the period by category" columns={['Category', 'Amount']} empty="No expenses recorded in this period."
              rows={d.expenses.byCategory.filter((c: any) => c.total_minor).map((c: any) => ({ label: label(c.key), value: c.total_minor, display: usd(c.total_minor) }))} />
            <Bars caption="Expenses by where they belong" columns={['Allocation', 'Amount']} empty="No expenses recorded in this period."
              rows={d.margins.byDepartment.filter((c: any) => c.total_minor).map((c: any) => ({ label: label(c.key), value: c.total_minor, display: usd(c.total_minor) }))} />
          </Panel>
          <Panel title="Contribution margins" wide support={d.overhead.method}>
            <div className="an-picker" role="group" aria-label="Margins by">
              {([['byClient', 'Client'], ['byService', 'Service'], ['byChannel', 'Channel']] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={by === k} onClick={() => setBy(k)}>{l}</button>)}
            </div>
            {by === 'byService' ? <p className="an-note">{d.margins.serviceNote}</p> : null}
            <Bars caption="Contribution (revenue less direct costs)" columns={['Group', 'Contribution']} empty="No revenue or direct cost in this period."
              rows={d.margins[by].map((x: any) => ({ label: label(x.key), value: x.contribution, display: usd(x.contribution), note: x.contribution_margin === null ? undefined : `${x.contribution_margin}% margin` }))} />
            <Table empty="No revenue or direct cost in this period." rows={d.margins[by]} cols={[
              ['Group', (x) => label(x.key)], ['Revenue', (x) => usd(x.revenue)], ['Direct cost', (x) => usd(x.direct)], ['Contribution', (x) => usd(x.contribution)],
              ...(by === 'byChannel' ? [] : [['Overhead share', (x: any) => usd(x.overhead)], ['After overhead', (x: any) => usd(x.after_overhead)]] as Array<[string, (x: any) => string]>),
            ]} />
          </Panel>
        </div>
      )}
    </View>
  );
}
