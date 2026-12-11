import { useCallback, useState } from 'react';
import { ApiError, get, post, put, useResource } from '../lib';
import { QuestionFlow, fileToBase64, type FlowFile, type FlowQuestion } from '../questionnaire-flow';
import { shortDate } from '../studio/parts';

// Manual phone answer entry (master brief §6, G1 / MB-6.6): during a call a
// team member with access to this client fills in the SAME published
// questionnaire the client would get by link, one question at a time. The
// server records it as entered by that member (audited) and stores it as a
// questionnaire submission, so "Questionnaire completed" derives normally.
// Nothing is sent to the client.

interface Entry { id: string; versionId: string; name: string; version: number; questions: FlowQuestion[]; answers: Record<string, string>; status: string; resumeKey: string | null; enteredBy: string | null; submittedAt: string | null; files: FlowFile[] }

export function PhoneEntry({ d, id, reload }: { d: any; id: string; reload: () => void }) {
  const published: Array<{ id: string; name: string; version: number; key: string; questions: number }> = d.questionnaire.published;
  const [list, reloadList] = useResource<{ entries: any[]; files: any[] }>(`/api/onboarding/profiles/${id}/questionnaire-entries`);
  const preferred = published.find((v) => v.key === 'client-onboarding') ?? published[0];
  const [versionId, setVersionId] = useState(preferred?.id ?? '');
  const [entry, setEntry] = useState<Entry | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const open = async (start: () => Promise<Entry>) => {
    setErr(null); setDone(null); setBusy(true);
    try { setEntry(await start()); } catch (e) { setErr(e instanceof ApiError ? e.failure.message : 'Could not open the questionnaire.'); } finally { setBusy(false); }
  };
  const save = useCallback((answers: Record<string, string>, at: string) => put(`/api/questionnaire-entries/${entry?.id}/answers`, { answers, at }), [entry?.id]);
  const upload = useCallback(async (questionKey: string, file: File) => post<FlowFile>(`/api/questionnaire-entries/${entry?.id}/files`, { questionKey, filename: file.name, mime: file.type, base64: await fileToBase64(file) }), [entry?.id]);
  const submit = useCallback(async (answers: Record<string, string>) => {
    await post(`/api/questionnaire-entries/${entry?.id}/submit`, { answers });
    setEntry(null);
    setDone('Answers submitted and recorded as entered by you. The questionnaire stage now shows as completed.');
    reloadList();
    reload();
  }, [entry?.id, reload, reloadList]);

  const versionName = (vid: string) => { const v = published.find((x) => x.id === vid); return v ? `${v.name} · version ${v.version}` : 'Questionnaire'; };
  const entries = list.state === 'ready' ? list.data.entries : [];
  const files = list.state === 'ready' ? list.data.files : [];

  return (
    <div className="ws-card" style={{ marginTop: 12 }}>
      <h3 className="ws-h3" id="pf-phone">Fill in during a call</h3>
      <p className="ws-note" style={{ marginTop: 8 }}>Type the client's answers into the same questionnaire their private link uses, one question at a time. It saves as you go and is recorded as entered by you. Nothing is sent to the client.</p>
      {done ? <p className="ws-note" role="status">{done}</p> : null}
      {entry ? (
        <section aria-label={`Answers for ${versionName(entry.versionId)}`} style={{ marginTop: 12 }}>
          <QuestionFlow key={entry.id} questions={entry.questions} initialAnswers={entry.answers} initialAt={entry.resumeKey} files={entry.files} save={save} upload={upload} submit={submit} submitLabel="Submit for the client" headingLevel={4}
            fileHref={(f) => `/api/questionnaire-files/${f.id}`}
            intro={<p className="ws-row-support" style={{ marginTop: 0 }}>{versionName(entry.versionId)}{entry.enteredBy ? ` · last entered by ${entry.enteredBy}` : ''}</p>} />
          <div className="ws-actions"><button type="button" className="secondary" onClick={() => { setEntry(null); reloadList(); }}>Close (answers stay saved)</button></div>
        </section>
      ) : published.length ? (
        <div className="ws-form" style={{ marginTop: 12 }}>
          <label>Questionnaire
            <select value={versionId} onChange={(e) => setVersionId(e.target.value)}>
              {published.map((v) => <option key={v.id} value={v.id}>{v.name} · version {v.version} ({v.questions} questions)</option>)}
            </select>
          </label>
          <div className="ws-actions" style={{ marginTop: 0 }}>
            <button type="button" disabled={busy || !versionId} onClick={() => void open(() => post<Entry>(`/api/onboarding/profiles/${id}/questionnaire-entries`, { versionId }))}>
              {entries.some((x) => x.version_id === versionId && x.status === 'draft') ? 'Continue entering answers' : 'Start entering answers'}
            </button>
          </div>
        </div>
      ) : <p className="ws-note">No questionnaire is published yet.</p>}
      {err ? <p className="ws-note" role="alert">{err}</p> : null}
      {list.state === 'error' ? <p className="ws-note" role="alert">Could not load earlier entries: {list.failure.message}</p> : null}
      {entries.length ? (
        <ul className="ws-rows" style={{ marginTop: 12 }} aria-label="Answers entered by the team">
          {entries.map((x) => (
            <li key={x.id}>
              <div className="ws-row" style={{ padding: '10px 0', minHeight: 0 }}>
                <span className="ws-row-text">
                  <span className="ws-row-title" style={{ fontWeight: 500, fontSize: 15 }}>{versionName(x.version_id)}</span>
                  <span className="ws-row-support">{x.status === 'submitted' ? `Submitted ${shortDate(x.submitted_at)}` : `Draft, saved ${shortDate(x.autosaved_at)}`} · entered by {x.entered_by ?? 'a team member'}</span>
                </span>
                {x.status === 'draft' && !entry ? <span className="ws-row-end"><button type="button" className="secondary sm" disabled={busy} onClick={() => void open(() => get<Entry>(`/api/questionnaire-entries/${x.id}`))}>Continue</button></span> : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {files.length ? (
        <>
          <h4 className="ws-h3" style={{ marginTop: 16 }}>Files from questionnaires</h4>
          <ul className="ws-rows" aria-label="Files from questionnaires">
            {files.map((f) => (
              <li key={f.id}><div className="ws-row" style={{ padding: '10px 0', minHeight: 0 }}>
                <span className="ws-row-text"><span className="ws-row-title" style={{ fontWeight: 500, fontSize: 15 }}><a href={`/api/questionnaire-files/${f.id}`}>{f.filename}</a></span>
                  <span className="ws-row-support">{f.question_key} · {f.entry_channel === 'team' ? 'uploaded by the team' : 'uploaded by the client'} · {shortDate(f.created_at)}</span></span>
              </div></li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
