import { useState, type CSSProperties, type FormEvent } from 'react';
import { put, useAction } from '../lib';
import { Row } from './parts';

// Delivery targets on the Scaling Map Roadmap header (MB-8.9). The server
// computes every status from the real tasks; this only shows it. The owner
// or a manager can set or adjust a target (audited); staff read only. With
// no target: "No target set". Targets are not promises.

const STATUS: Record<string, { text: string; cls: string; style?: CSSProperties }> = {
  on_track: { text: 'On track', cls: 'ok' },
  at_risk: { text: 'At risk', cls: 'warn' },
  late: { text: 'Late', cls: '', style: { background: '#fde8e8', color: '#8a1c1c' } },
  done: { text: 'Done on target', cls: 'ok' },
  done_late: { text: 'Done late', cls: 'warn' },
  not_measurable: { text: 'Not measurable', cls: '' },
  no_target: { text: 'No target set', cls: '' },
};

const fmtDay = (d: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

export function DeliveryTargets({ projectId, dv, reload }: { projectId: string; dv: any; reload: () => void }) {
  const a = useAction();
  const [edit, setEdit] = useState<{ key: string | null; title: string; version: number; targetOn: string; note: string } | null>(null);
  const rows = [dv.project, ...dv.milestones];
  const submit = (ev: FormEvent, clear = false) => {
    ev.preventDefault();
    if (!edit) return;
    void a.run(async () => {
      await put(`/api/studio/projects/${projectId}/targets`, { milestoneKey: edit.key, targetOn: clear ? null : edit.targetOn, note: edit.note || null, expectedVersion: edit.version });
      setEdit(null);
      reload();
    }, clear ? 'Target cleared.' : 'Target saved.');
  };
  return (
    <section aria-labelledby="dt-h" className="ws-card ws-section">
      <h2 id="dt-h" className="ws-h2" style={{ marginTop: 0 }}>Delivery targets</h2>
      <ul className="ws-rows">
        {rows.map((t: any) => {
          const s = STATUS[t.status] ?? { text: t.status, cls: '' };
          return (
            <li key={t.milestoneKey ?? 'project'}>
              <Row title={t.title}
                support={<>{t.targetOn ? `${t.source === 'plan' ? 'Plan date' : 'Target'} ${fmtDay(t.targetOn)}` : 'No target set'}{t.targetOn ? ` · ${t.reason}` : ''}{t.note ? ` · ${t.note}` : ''}</>}
                end={<>
                  <span className={`ws-badge ${s.cls}`} style={s.style}>{s.text}</span>
                  {dv.canSet ? <button type="button" className="secondary sm" aria-label={`Set target: ${t.title}`} onClick={() => setEdit({ key: t.milestoneKey, title: t.title, version: t.version, targetOn: t.source === 'set' ? t.targetOn : '', note: t.note ?? '' })}>Set</button> : null}
                </>} />
            </li>
          );
        })}
      </ul>
      {!dv.plan ? <p className="ws-note">Milestone targets appear once the owner approves the scaling plan.</p> : null}
      {edit ? (
        <form className="ws-form" onSubmit={(e) => submit(e)} style={{ marginTop: 12 }} aria-label={`Target for ${edit.title}`}>
          <label>Target day for {edit.title}<input type="date" required value={edit.targetOn} onChange={(e) => setEdit({ ...edit, targetOn: e.target.value })} /></label>
          <label>Note (optional)<input maxLength={2000} value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></label>
          <div className="ws-actions" style={{ marginTop: 0 }}>
            <button type="submit" disabled={a.busy}>Save target</button>
            {edit.version ? <button type="button" className="secondary" disabled={a.busy} onClick={(e) => submit(e as unknown as FormEvent, true)}>Clear target</button> : null}
            <button type="button" className="secondary" onClick={() => setEdit(null)}>Cancel</button>
          </div>
        </form>
      ) : null}
      {a.node}
      <details className="ws-details" style={{ marginTop: 8 }}>
        <summary className="ws-note" style={{ cursor: 'pointer' }}>Accelerated delivery guide</summary>
        <ul className="ws-rows">{dv.guide.map((g: any) => <li key={g.area}><Row title={g.area} end={g.days} /></li>)}</ul>
      </details>
      <p className="ws-note">{dv.caution} Days are in {dv.timezone}; started {fmtDay(dv.startOn)}.{dv.canSet ? '' : ' Only the owner or a manager can change a target.'}</p>
    </section>
  );
}
