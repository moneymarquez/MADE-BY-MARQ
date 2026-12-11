import { useState, type FormEvent } from 'react';
import { Empty, View, put, useAction, useResource } from './lib';
import './registry.css';

// Registry facts for workflows and integrations (master brief §9,
// MB-9.10): official API docs, auth, scopes, setup, limits, pricing,
// terms, owner-only steps, manual fallback, isolation, approval and tests.
// Each fact shows its source and when it was verified; an unverified fact
// says so, and the classification stays "Conditional until verified" until
// every core fact is verified. Owner and manager edit; others read.

export function RegistryFacts({ kind, subjectKey, title }: { kind: 'workflow' | 'connector'; subjectKey: string; title?: string }) {
  const [r, reload] = useResource<any>(`/api/registry/${kind}/${encodeURIComponent(subjectKey)}/facts`);
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <section className="rg" aria-labelledby={`rg-${subjectKey}`}>
      <h2 id={`rg-${subjectKey}`}>{title ?? 'Registry facts'}</h2>
      <View r={r} retry={reload} loading="Loading registry facts">
        {(d) => (
          <>
            <p className="rg-class"><span className={d.classification === 'verified' ? 'rg-chip ok' : 'rg-chip'}>{d.label}</span> {d.coreVerified} of {d.coreTotal} core facts verified.{d.classification === 'verified' ? '' : ' No live autonomy until every core fact is verified, certified and approved.'}</p>
            <ul className="rg-list">
              {d.facts.map((f: any) => (
                <li key={f.key}>
                  <div className="rg-row">
                    <span className="rg-main">
                      <span className="rg-label">{f.label}{f.core ? '' : ' (optional)'}</span>
                      <span className="rg-value">{f.value ?? 'Not recorded'}</span>
                      <span className="rg-meta">
                        {f.value ? (f.verified ? `Verified ${new Date(f.verifiedAt).toLocaleDateString()}${f.verifiedBy ? ` by ${f.verifiedBy}` : ''}` : 'Unverified') : null}
                        {f.sourceUrl ? <> · <a href={f.sourceUrl} target="_blank" rel="noopener noreferrer">Source<span className="sr"> for {f.label} (opens in a new tab)</span></a></> : f.value ? ' · No source yet' : null}
                        {!f.value && f.catalogHint ? <>From the catalog (unverified): {f.catalogHint.value}</> : null}
                      </span>
                    </span>
                    {d.canEdit ? <button type="button" className="secondary sm" aria-expanded={editing === f.key} onClick={() => setEditing(editing === f.key ? null : f.key)}>{f.value ? 'Edit' : 'Add'}<span className="sr"> {f.label}</span></button> : null}
                  </div>
                  {editing === f.key ? <FactForm kind={kind} subjectKey={subjectKey} f={f} onDone={() => { setEditing(null); reload(); }} /> : null}
                </li>
              ))}
            </ul>
          </>
        )}
      </View>
    </section>
  );
}

function FactForm({ kind, subjectKey, f, onDone }: { kind: string; subjectKey: string; f: any; onDone: () => void }) {
  const a = useAction();
  const [value, setValue] = useState<string>(f.value ?? f.catalogHint?.value ?? '');
  const [url, setUrl] = useState<string>(f.sourceUrl ?? f.catalogHint?.url ?? '');
  const [verified, setVerified] = useState<boolean>(f.verified);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      await put(`/api/registry/${kind}/${encodeURIComponent(subjectKey)}/facts/${f.key}`, { value, sourceUrl: url.trim() || null, verified, expectedVersion: f.version });
      onDone();
    });
  };
  return (
    <form className="rg-form" onSubmit={submit}>
      <label>{f.label}<textarea required maxLength={4000} value={value} onChange={(e) => setValue(e.target.value)} /></label>
      <label>Official source (https)<input type="url" maxLength={500} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" /></label>
      <div className="rg-switch">
        <button type="button" role="switch" aria-checked={verified} aria-labelledby={`rgv-${f.key}`} onClick={() => setVerified(!verified)}><span aria-hidden="true" /></button>
        <span id={`rgv-${f.key}`}>I checked this against the official source today</span>
      </div>
      <p className="rg-meta">Changing the text or the source clears an earlier verification. Public documentation only; never paste a key or password.</p>
      <div className="rg-actions"><button type="submit" className="sm" disabled={a.busy || !value.trim() || (verified && !url.trim())}>Save</button></div>
      {a.node}
    </form>
  );
}

export function IntegrationsRegistry({ rest }: { rest: string[] }) {
  const [r, reload] = useResource<any>('/api/registry/connectors');
  const key = rest[0] ?? null;
  if (key) {
    return (
      <div className="rg-page">
        <p className="rg-meta"><a href="/app/taskdesk/integrations">All integrations</a></p>
        <RegistryFacts kind="connector" subjectKey={key} title={`Integration: ${key.replace(/_/g, ' ')}`} />
      </div>
    );
  }
  return (
    <div className="rg-page">
      <View r={r} retry={reload} loading="Loading integrations">
        {(d) => d.connectors.length ? (
          <ul className="rg-list">
            {d.connectors.map((c: any) => (
              <li key={c.key}>
                <a className="rg-row rg-link" href={`/app/taskdesk/integrations/${c.key}`}>
                  <span className="rg-main">
                    <span className="rg-label">{c.name}</span>
                    <span className="rg-meta">{c.families.join(', ')} · {c.fieldGuideIds.length} field-guide workflow(s) · {c.coreVerified} of {c.coreTotal} core facts verified</span>
                  </span>
                  <span className={c.classification === 'verified' ? 'rg-chip ok' : 'rg-chip'}>{c.label}</span>
                </a>
              </li>
            ))}
          </ul>
        ) : <Empty title="No integrations in the catalog." />}
      </View>
    </div>
  );
}
