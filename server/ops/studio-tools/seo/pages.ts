import type { Ctx } from '../../context';
import { many, one, tx } from '../../db';
import { audit } from '../../audit';
import { conflict, denied, invalid } from '../../errors';
import { leadOnly, projectOf, seoProject } from './access';
import { sites } from './audits';
import { snippetCheck, type PageMeasure } from './rules';

// Pages: title and meta description previews from the latest audit, and
// draft edits that the owner or a manager approves. Nothing is published
// from here: an approved draft is applied in the site editor by a person
// (or a delegated task), and the next audit verifies it.

export async function pagesView(ctx: Ctx, projectId: string) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  const ss = (await sites(ctx.db, m.organizationId, p.id)).filter((s) => s.role === 'client');
  const runs = await many<{ site_id: string; id: string; provider: string; created_at: Date; pages: PageMeasure[] }>(ctx.db,
    `select distinct on (site_id) site_id, id, provider, created_at, pages from ops.seo_audit_runs where organization_id=$1 and project_id=$2 and status='completed' order by site_id, created_at desc`, [m.organizationId, p.id]);
  const drafts = await many<{ id: string; site_id: string; page_url: string; current_title: string | null; current_meta: string | null; current_source: string | null; proposed_title: string; proposed_meta: string; rationale: string | null; status: string; version: number; created_by: string; author: string | null; decided: string | null; decision_note: string | null; updated_at: Date }>(ctx.db,
    `select d.id, d.site_id, d.page_url, d.current_title, d.current_meta, d.current_source, d.proposed_title, d.proposed_meta, d.rationale, d.status, d.version, d.created_by,
            coalesce(a.display_name, a.email) author, coalesce(b.display_name, b.email) decided, d.decision_note, d.updated_at
       from ops.seo_page_drafts d join ops.memberships a on a.id=d.created_by left join ops.memberships b on b.id=d.decided_by
      where d.organization_id=$1 and d.project_id=$2 order by d.updated_at desc`, [m.organizationId, p.id]);
  return {
    sites: ss.map((s) => {
      const r = runs.find((x) => x.site_id === s.id);
      return {
        id: s.id, url: s.url, name: s.name,
        audit: r ? { id: r.id, provider: r.provider, at: r.created_at } : null,
        pages: (r?.pages ?? []).filter((pg) => pg.status == null || pg.status < 400).map((pg) => ({
          url: pg.url, title: pg.title, meta: pg.metaDescription,
          check: pg.title == null && pg.metaDescription == null ? null : snippetCheck(pg.title ?? '', pg.metaDescription ?? ''),
        })),
      };
    }),
    drafts: drafts.map((d) => ({ ...d, check: snippetCheck(d.proposed_title, d.proposed_meta), mine: d.created_by === m.id })),
    canDecide: m.role === 'owner' || m.role === 'manager',
  };
}

export async function createDraft(ctx: Ctx, projectId: string, i: { siteId: string; pageUrl: string; proposedTitle: string; proposedMeta: string; rationale?: string | null }) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  const site = (await sites(ctx.db, m.organizationId, p.id)).find((s) => s.id === i.siteId && s.role === 'client');
  if (!site) throw invalid('Choose one of the client’s sites on this project.');
  if (!i.pageUrl.startsWith(site.url)) throw invalid('The page must be on the chosen site.');
  const last = await one<{ pages: PageMeasure[]; provider: string; created_at: Date }>(ctx.db, `select pages, provider, created_at from ops.seo_audit_runs where organization_id=$1 and site_id=$2 and status='completed' order by created_at desc limit 1`, [m.organizationId, site.id]);
  const page = last?.pages.find((x) => x.url === i.pageUrl);
  const r = (await one<{ id: string }>(ctx.db, `insert into ops.seo_page_drafts (organization_id, client_id, project_id, site_id, page_url, current_title, current_meta, current_source, proposed_title, proposed_meta, rationale, created_by)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
    [m.organizationId, p.client_id, p.id, site.id, i.pageUrl, page?.title ?? null, page?.metaDescription ?? null, page && last ? `Audit ${last.created_at.toISOString().slice(0, 10)} (${last.provider})` : null,
      i.proposedTitle.trim(), i.proposedMeta.trim(), i.rationale ?? null, m.id]))!;
  await audit(ctx.db, ctx, { action: 'seo.draft_create', subjectType: 'seo_page_draft', subjectId: r.id, outcome: 'succeeded', scope: { project_id: p.id } });
  return r;
}

type Act = { action: 'edit'; proposedTitle: string; proposedMeta: string; rationale?: string | null } | { action: 'submit' } | { action: 'withdraw' } | { action: 'approve' | 'reject'; note?: string | null };

export async function actOnDraft(ctx: Ctx, draftId: string, i: Act & { expectedVersion: number }) {
  const projectId = await projectOf(ctx.db, ctx, 'seo_page_drafts', draftId);
  const { m } = await seoProject(ctx.db, ctx, projectId);
  if (i.action === 'approve' || i.action === 'reject') await leadOnly(ctx, m, `seo.draft_${i.action}`, projectId);
  return tx(ctx.db, async (c) => {
    const d = (await one<{ status: string; version: number; created_by: string }>(c, `select status, version, created_by from ops.seo_page_drafts where id=$1 and organization_id=$2 for update`, [draftId, m.organizationId]))!;
    if (d.version !== i.expectedVersion) throw conflict('stale', 'This draft changed. Reload and try again.');
    const lead = m.role === 'owner' || m.role === 'manager';
    const author = d.created_by === m.id;
    const need = (states: string[]) => { if (!states.includes(d.status)) throw conflict('bad_state', `This draft is ${d.status}.`); };
    let set = '';
    const params: unknown[] = [draftId];
    if (i.action === 'edit') {
      need(['draft']);
      if (!author && !lead) throw denied('Only the author, the owner or a manager can edit this draft.');
      set = `proposed_title=$2, proposed_meta=$3, rationale=$4`;
      params.push(i.proposedTitle.trim(), i.proposedMeta.trim(), i.rationale ?? null);
    } else if (i.action === 'submit') {
      need(['draft']);
      if (!author && !lead) throw denied('Only the author, the owner or a manager can submit this draft.');
      set = `status='submitted', submitted_at=now()`;
    } else if (i.action === 'withdraw') {
      need(['draft', 'submitted']);
      if (!author && !lead) throw denied('Only the author, the owner or a manager can withdraw this draft.');
      set = `status='withdrawn'`;
    } else {
      need(['submitted']);
      set = `status=$2, decided_by=$3, decided_at=now(), decision_note=$4`;
      params.push(i.action === 'approve' ? 'approved' : 'rejected', m.id, i.note ?? null);
    }
    await c.query(`update ops.seo_page_drafts set ${set}, version=version+1, updated_at=now() where id=$1`, params);
    await audit(c, ctx, { action: `seo.draft_${i.action}`, subjectType: 'seo_page_draft', subjectId: draftId, outcome: 'succeeded', version: d.version + 1, scope: { project_id: projectId } });
    return { version: d.version + 1 };
  });
}
