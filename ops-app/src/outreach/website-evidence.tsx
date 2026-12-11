import { View, label, post, useAction, useAsk, useResource, when } from '../lib';
import { useDialing } from './perm';

// "Confirmed no website" (MB-5.5): the verdict and the dated evidence
// behind it, each with its source. A listing with no website field is not
// proof. Reps record what the business told them; the listed-site check and
// website research run through the research provider and are refused (not
// faked) when research is off.

/* eslint-disable @typescript-eslint/no-explicit-any */
const KIND: Record<string, string> = { rep_confirmation: 'Rep confirmation', dead_site_check: 'Listed website check', provider_observation: 'Website research' };
const RESULT: Record<string, string> = { no_website: 'No website', has_website: 'Has a website', inconclusive: 'Inconclusive' };

export function WebsiteEvidence({ businessId, onChanged }: { businessId: string; onChanged?: () => void }) {
  const [r, reload] = useResource<any>(`/api/lie/businesses/${businessId}/website-evidence`);
  const dial = useDialing();
  const a = useAction();
  const { ask, node } = useAsk();
  const done = () => { reload(); onChanged?.(); };
  const confirm = (result: 'no_website' | 'has_website') => void a.run(async () => {
    const v = await ask({ title: result === 'no_website' ? 'They have no website' : 'They have a website', body: 'Record what the business told you on the call. It is kept with today’s date and your name.',
      fields: [...(result === 'has_website' ? [{ name: 'url', label: 'Website address (if they gave it)', hint: 'Starts with https://' }] : []), { name: 'note', label: 'What they said', type: 'textarea' as const }], confirmLabel: 'Save' });
    if (!v) return null;
    const x = await post(`/api/lie/businesses/${businessId}/website-evidence`, { result, url: v.url ? String(v.url) : null, note: v.note ? String(v.note) : null });
    done();
    return x;
  }, (x) => (x ? 'Saved.' : null));
  const check = (what: 'website-check' | 'website-research') => void a.run(async () => { const x = await post(`/api/lie/businesses/${businessId}/${what}`, {}); done(); return x; },
    (x: any) => `${what === 'website-check' ? 'Listed website checked' : 'Website research done'}: ${RESULT[x.result] ?? x.result}.`);
  return (
    <View r={r} retry={reload} loading="Loading website evidence">
      {(d) => (
        <div className="stack" data-testid="website-evidence">
          {d.verdict.state === 'confirmed_none' ? <p><strong>Confirmed: {d.verdict.listedSiteDead ? 'the listed website is gone' : 'no website'}.</strong> {KIND[d.verdict.basis.kind]}, {when(d.verdict.basis.observed_at)}: {d.verdict.basis.source}.</p>
            : d.verdict.state === 'none_found' ? <p><strong>No website found.</strong> The listing has none and nothing has confirmed it. That is not proof they have no site: ask.</p>
              : d.verdict.basis ? <p className="small">Website confirmed by {KIND[d.verdict.basis.kind]?.toLowerCase()}, {when(d.verdict.basis.observed_at)}{d.verdict.basis.url ? <>: <a href={d.verdict.basis.url} target="_blank" rel="noopener noreferrer">{d.verdict.basis.url} ↗</a></> : null}.</p> : null}
          {d.items.length ? (
            <details>
              <summary>Website evidence ({d.items.length})</summary>
              <ul className="or-evidence">
                {d.items.map((x: any) => (
                  <li key={x.id} className="small"><strong>{RESULT[x.result]}</strong> · {KIND[x.kind] ?? label(x.kind)} · {when(x.observed_at)}<br /><span className="or-muted">{x.source}{x.recorded_by ? ` · ${x.recorded_by}` : ''}{x.note ? ` · “${x.note}”` : ''}</span></li>
                ))}
              </ul>
            </details>
          ) : null}
          <div className="or-row-actions">
            {dial.can('log_follow_ups') ? <>
              <button type="button" className="secondary sm" disabled={a.busy} onClick={() => confirm('no_website')}>They have no website</button>
              <button type="button" className="secondary sm" disabled={a.busy} onClick={() => confirm('has_website')}>They have a website</button>
            </> : null}
            {dial.can('create_lead_searches') && d.research !== 'off' ? <>
              {d.business.website ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => check('website-check')}>Check listed website</button> : null}
              <button type="button" className="secondary sm" disabled={a.busy} onClick={() => check('website-research')}>Research website</button>
            </> : null}
          </div>
          {d.research === 'off' ? <p className="or-muted small">Website checks are off (research switch OPS_FLAG_LIE_WEB_RESEARCH). Ask the business, or ask the owner to switch research on.</p> : null}
          {a.node}
          {node}
        </div>
      )}
    </View>
  );
}
