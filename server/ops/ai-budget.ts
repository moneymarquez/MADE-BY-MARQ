import type { Ctx } from './context';
import { tx } from './db';
import { BudgetExhausted, release, reserve, settle } from './growth-engine/budget';
import type { ModelGateway } from './model-gateway';

// The organization's AI spending ceiling (owner-set daily and monthly
// limits in Agent settings; 0 = no paid AI at all). Every paid model call —
// agent runs, lead research, outreach drafts, the second reviewer —
// reserves its worst-case estimate against the same ledger (ops.ge_spend)
// before the call, under a per-organization lock, so concurrent calls and
// retries can never together pass the ceiling. The reservation is settled
// with the actual cost when the provider answers, or released when nothing
// was spent. The deterministic fixture model costs nothing and reserves
// nothing.

/** A real, paid model (anything but the fixture). */
export const isPaid = (g: ModelGateway | undefined | null): g is ModelGateway => !!g && g.provider !== 'fixture';

export type Hold = { id: string; settle: (actualMinor: number) => Promise<void>; release: () => Promise<void> };

/** Reserve `estimateMinor` for one paid call. Returns null (with the reason)
 *  when the ceiling would be passed or is not set. */
export async function holdAiSpend(ctx: Ctx, orgId: string, g: ModelGateway, estimateMinor: number, ref: string | null): Promise<Hold | { refused: string }> {
  let id: string;
  try {
    id = await tx(ctx.db, async (c) => {
      await c.query(`insert into ops.ge_settings (organization_id) values ($1) on conflict do nothing`, [orgId]);
      return reserve(c, orgId, { amountMinor: estimateMinor, provider: `${g.provider}:${g.model}`, kind: 'model', jobId: ref }, ctx.now());
    });
  } catch (err) {
    if (err instanceof BudgetExhausted) return { refused: `${err.reason.replace(/growth work/g, 'AI').replace(/growth/g, 'AI')}. Set or raise the AI spending ceiling in Agent settings.` };
    throw err;
  }
  let done = false;
  return {
    id,
    settle: async (actual) => { if (done) return; done = true; await settle(ctx.db, id, actual); },
    release: async () => { if (done) return; done = true; await release(ctx.db, id); },
  };
}
