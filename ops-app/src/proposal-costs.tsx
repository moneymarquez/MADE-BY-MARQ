import { useState, type FormEvent } from 'react';
import { Field, Table, View, money, put, useAction, useResource } from './lib';

// Owner-only cost and margin per proposal option (MB-6.11). Rendered only
// for the owner; the server also refuses everyone else (403) and no other
// response carries a cost. The cost is an internal estimate: it is never
// shown to the client and is not part of what the client accepts.

const pct = (x: number | null) => (x === null ? '—' : `${x}%`);

export function OptionCosts({ proposalId }: { proposalId: string }) {
  const [r, reload] = useResource<any>(`/api/proposals/${proposalId}/costs`);
  const a = useAction();
  const [edit, setEdit] = useState<{ key: string; version: number; amount: string; note: string } | null>(null);
  const save = (ev: FormEvent) => {
    ev.preventDefault();
    if (!edit) return;
    const costMinor = Math.round(Number(edit.amount.replace(/[^0-9.]/g, '')) * 100);
    if (!Number.isFinite(costMinor) || edit.amount.trim() === '') { a.setMsg({ ok: false, text: 'Type the estimated delivery cost, for example 1200.00.' }); return; }
    void a.run(async () => {
      await put(`/api/proposals/${proposalId}/costs/${edit.key}`, { costMinor, note: edit.note || null, expectedVersion: edit.version });
      setEdit(null);
      reload();
    }, 'Cost saved (owner only, audited).');
  };
  return (
    <section aria-label="Cost and margin (owner only)" className="stack">
      <h5>Cost and margin <span className="muted small">(owner only)</span></h5>
      <View r={r} retry={reload} loading="Loading costs">
        {(d) => (
          <>
            <p className="muted small">{d.note}</p>
            <Table empty="No options." rows={d.options} cols={[
              ['Option', (o) => o.name],
              ['Price', (o) => money(o.priceMinor, d.currency)],
              ['Estimated delivery cost', (o) => o.costMinor === null
                ? <span className="muted">Not set{o.unknownCosts?.length ? ` (unknown: ${o.unknownCosts.map((u: { code: string; label: string }) => `${u.code} ${u.label}`).join('; ')})` : o.estimateMissing.length ? ` (no catalog estimate for ${o.estimateMissing.join(', ')})` : ''}</span>
                : <>{money(o.costMinor, d.currency)} <span className="muted small">{o.costSource === 'owner' ? `set by ${o.costSetBy ?? 'owner'}` : 'catalog estimate, not confirmed'}</span></>],
              ['Margin', (o) => (o.marginMinor === null ? '—' : money(o.marginMinor, d.currency))],
              ['Margin %', (o) => pct(o.marginPercent)],
              ['Action', (o) => <button type="button" className="secondary" disabled={a.busy} onClick={() => setEdit({ key: o.key, version: o.costVersion, amount: o.costMinor === null ? '' : (o.costMinor / 100).toFixed(2), note: o.costNote ?? '' })}>Set cost: {o.name}</button>],
            ]} />
            {edit ? (
              <form className="stack" onSubmit={save} aria-label="Set estimated delivery cost">
                <Field label={`Estimated delivery cost for ${d.options.find((o: any) => o.key === edit.key)?.name} (${String(d.currency).toUpperCase()})`}>
                  <input inputMode="decimal" required value={edit.amount} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} />
                </Field>
                <Field label="Note (optional)"><input maxLength={2000} value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></Field>
                <div className="row"><button type="submit" disabled={a.busy}>Save cost</button><button type="button" className="secondary" onClick={() => setEdit(null)}>Cancel</button></div>
              </form>
            ) : null}
            {a.node}
          </>
        )}
      </View>
    </section>
  );
}
