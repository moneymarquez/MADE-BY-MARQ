import { useId, useRef, useState, type FormEvent } from 'react';
import { post, useAction } from '../../../lib';
import { shortDate } from '../../parts';
import { fileToBase64 } from '../../../questionnaire-flow';
import type { Asset } from './Inspector';

// Direct image upload in the Design Studio (run 2 WS-L). The browser check
// here is only a convenience: the server checks the declared type, the
// size and the file's own first bytes (the same checks as the questionnaire
// uploads) and its message is shown as is. Uploaded images become choices
// in every "Image" picker of this client's designs, next to the client's
// questionnaire uploads. Files are read back only through the authorized
// download route.

const TYPE_NAMES: Record<string, string> = { 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/webp': 'WebP' };
const mb = (n: number) => `${Math.round((n / 1_000_000) * 10) / 10} MB`;
const kb = (n: number) => (n >= 1_000_000 ? mb(n) : `${Math.max(1, Math.round(n / 1000))} KB`);

export function AssetUpload({ documentId, assets, limits, onUploaded }: { documentId: string; assets: Asset[]; limits: { mimes: string[]; maxBytes: number }; onUploaded: () => void }) {
  const fileId = useId();
  const noteId = useId();
  const helpId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const a = useAction();
  const types = limits.mimes.map((m) => TYPE_NAMES[m] ?? m).join(', ');
  const mine = assets.filter((x) => x.source === 'design');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!file) { a.setMsg({ ok: false, text: 'Choose an image file first.' }); return; }
    if (file.size === 0 || file.size > limits.maxBytes) { a.setMsg({ ok: false, text: `${file.name}: images must be between 1 byte and ${mb(limits.maxBytes)}.` }); return; }
    void a.run(async () => {
      const base64 = await fileToBase64(file);
      // The declared type is what the browser reports; the server re-checks
      // the content and refuses anything that is not really that image type.
      return post<{ filename: string }>(`/api/studio-tools/design/documents/${documentId}/assets`, { filename: file.name, mime: file.type || 'application/octet-stream', base64, note: note.trim() || null });
    }, (r) => `${r.filename} uploaded. Choose it in an image’s “Image” setting.`).then((r) => {
      if (!r) return;
      setFile(null);
      setNote('');
      if (input.current) input.current.value = '';
      onUploaded();
    });
  };

  return (
    <section className="dz-assets" aria-labelledby={`${fileId}-h`}>
      <h3 className="ws-h3" id={`${fileId}-h`}>Images</h3>
      <form className="ws-form" onSubmit={submit} aria-label="Upload a design image">
        <div className="dz-f">
          <label htmlFor={fileId}>Upload an image</label>
          <input id={fileId} ref={input} className="dz-file" type="file" accept={limits.mimes.join(',')} aria-describedby={helpId} disabled={a.busy}
            onChange={(e) => { setFile(e.target.files?.[0] ?? null); a.setMsg(null); }} />
          <p className="ws-note" id={helpId} style={{ margin: 0 }}>{types}, up to {mb(limits.maxBytes)}. The file’s content is checked, so a renamed file of another type is refused.</p>
        </div>
        <div className="dz-f">
          <label htmlFor={noteId}>Note (optional)</label>
          <input id={noteId} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div><button type="submit" className="secondary" disabled={a.busy || !file}>{a.busy ? 'Uploading…' : 'Upload image'}</button></div>
        {a.node}
      </form>
      {mine.length ? (
        <ul className="ws-rows" aria-label="Uploaded design images">
          {mine.map((x) => (
            <li key={x.id} className="dz-fbitem">
              <p className="ws-row-title">{x.filename}</p>
              <p className="ws-row-support">{kb(x.size ?? 0)}{x.uploadedBy ? ` · ${x.uploadedBy}` : ''}{x.createdAt ? ` · ${shortDate(x.createdAt)}` : ''}{x.note ? ` · ${x.note}` : ''}{x.previewable ? '' : ' · too large to preview (over 3 MB)'}</p>
              <a className="ws-small" href={`/api/studio-tools/design/assets/${x.id}`} download={x.filename}>Download {x.filename}</a>
            </li>
          ))}
        </ul>
      ) : <p className="ws-note">No images uploaded in the Design Studio for this client yet.</p>}
    </section>
  );
}
