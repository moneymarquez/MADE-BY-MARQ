import { post, type useAction, type useAsk } from '../lib';

type Ask = ReturnType<typeof useAsk>['ask'];
type Run = ReturnType<typeof useAction>['run'];
/** Review of an agent draft (War Room and AI workspace). The draft came from
 *  an agent run, so a rejection asks why: the reason becomes an Academy
 *  lesson and the run is rejected with it (WS-J). */
export async function reviewDraft(ask: Ask, run: Run, messageId: string, decision: 'accepted' | 'rejected', reload: () => void) {
  let note: string | null = null;
  if (decision === 'rejected') {
    const v = await ask({ title: 'Reject this draft?', fields: [{ name: 'note', label: 'Why reject it', type: 'textarea', required: true, hint: 'At least 5 characters. It becomes a lesson candidate in the Academy.' }], confirmLabel: 'Reject draft', danger: true });
    if (!v) return;
    note = String(v.note);
  }
  await run(async () => { const x = await post<{ revoked?: boolean }>(`/api/ai/messages/${messageId}/review`, { decision, note }); reload(); return x; },
    (x) => (decision === 'accepted' ? 'Accepted. The run is accepted and the draft is the task’s evidence.'
      : x.revoked ? { ok: true, text: 'Rejected. The reason is a lesson candidate; the rejection rate crossed the limit, so the capability was revoked.' } : 'Rejected. The run is rejected and the reason is a lesson candidate in the Academy.'));
}
