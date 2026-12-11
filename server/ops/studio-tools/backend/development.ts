import type { Ctx, MembershipRef } from '../../context';
import { many, one, tx } from '../../db';
import { audit } from '../../audit';
import { denied, invalid } from '../../errors';
import { projectScope } from '../../delivery';
import { publicHttpsUrl } from './health';

// Backend Studio "Client development" view (master brief §7 Backend:
// "Client Development files/code/repo/agent activity"; run 2 WS-L). Built
// from records only:
//   - files and deliverables: the project's artifacts (latest version),
//     designer-uploaded images and the client's questionnaire uploads;
//   - agent activity: ops.agent_runs on this project (stage, cost, times);
//   - repository: the URL the owner or a manager recorded on the project,
//     and the GitHub connector record if one exists in the connector
//     registry. Nothing here calls GitHub or any other live API, so there
//     are no commits, branches or pull requests to show.
// Scope: projectScope (client access; another org or an ungranted client is
// 404). Recording or clearing the repository is owner / manager only,
// audited (a refusal is audited as denied).

export const NOT_CONNECTED = 'No repository connected — connect GitHub in Connectors (OT-CONN-01)';

const canRecord = (m: MembershipRef) => m.role === 'owner' || m.role === 'manager';

export async function developmentView(ctx: Ctx, projectId: string) {
  const { p, m } = await projectScope(ctx.db, ctx, projectId);
  const [proj, artifacts, designAssets, questionnaireFiles, runs, totals, connector] = await Promise.all([
    one<{ name: string; repository_url: string | null; repository_recorded_at: Date | null; recorded_by_name: string | null }>(ctx.db,
      `select x.name, x.repository_url, x.repository_recorded_at, coalesce(mm.display_name, mm.email) recorded_by_name
         from ops.projects x left join ops.memberships mm on mm.id=x.repository_recorded_by where x.organization_id=$1 and x.id=$2`, [m.organizationId, p.id]),
    many<{ id: string; title: string; kind: string; created_at: Date; version: number | null; status: string | null; mime_type: string | null; byte_size: string | null; version_at: Date | null; created_by_kind: string | null; versions: number }>(ctx.db,
      `select a.id, a.title, a.kind, a.created_at, v.version, v.status, v.mime_type, v.byte_size, v.created_at version_at, v.created_by_kind,
              (select count(*)::int from ops.artifact_versions vv where vv.organization_id=a.organization_id and vv.artifact_id=a.id) versions
         from ops.artifacts a
         left join lateral (select * from ops.artifact_versions v where v.organization_id=a.organization_id and v.artifact_id=a.id order by v.version desc limit 1) v on true
        where a.organization_id=$1 and a.project_id=$2 order by coalesce(v.created_at, a.created_at) desc limit 100`, [m.organizationId, p.id]),
    many<{ id: string; filename: string; mime_type: string; size_bytes: number; note: string | null; created_at: Date; by_name: string | null }>(ctx.db,
      `select d.id, d.filename, d.mime_type, d.size_bytes, d.note, d.created_at, coalesce(mm.display_name, mm.email) by_name
         from ops.design_assets d left join ops.memberships mm on mm.id=d.uploaded_by
        where d.organization_id=$1 and d.client_id=$2 and (d.project_id=$3 or d.engagement_id=$4) order by d.created_at desc limit 100`, [m.organizationId, p.client_id, p.id, p.engagement_id]),
    many<{ id: string; filename: string; mime_type: string; size_bytes: number; question_key: string; created_at: Date }>(ctx.db,
      `select id, filename, mime_type, size_bytes, question_key, created_at from ops.questionnaire_files
        where organization_id=$1 and client_id=$2 and engagement_id=$3 order by created_at desc limit 100`, [m.organizationId, p.client_id, p.engagement_id]),
    many<{ id: string; agent_name: string; capability: string; stage: string; status: string; cost_minor: string; estimate_minor: string; model: string; provider: string | null;
      refusal_reason: string | null; created_at: Date; started_at: Date | null; finished_at: Date | null; task_id: string | null; task_title: string | null }>(ctx.db,
      `select r.id, a.name agent_name, r.capability, r.stage, r.status, r.cost_minor, r.estimate_minor, r.model, r.provider, r.refusal_reason, r.created_at, r.started_at, r.finished_at, r.task_id, t.title task_title
         from ops.agent_runs r join ops.agent_identities a on a.id=r.agent_id left join ops.tasks t on t.id=r.task_id
        where r.organization_id=$1 and r.project_id=$2 order by r.created_at desc limit 50`, [m.organizationId, p.id]),
    one<{ n: number; cost: string | null }>(ctx.db, `select count(*)::int n, sum(cost_minor)::bigint cost from ops.agent_runs where organization_id=$1 and project_id=$2`, [m.organizationId, p.id]),
    one<{ key: string; name: string; status: string }>(ctx.db,
      `select key, name, status from ops.integration_connectors where organization_id=$1 and (provider_kind='github' or key ~ '^github') order by (status='live_ready') desc, created_at limit 1`, [m.organizationId]),
  ]);
  const ms = (a: Date | null, b: Date | null) => (a && b ? Math.max(0, new Date(b).getTime() - new Date(a).getTime()) : null);
  return {
    projectId: p.id,
    projectName: proj?.name ?? '',
    repository: {
      url: proj?.repository_url ?? null,
      recordedBy: proj?.recorded_by_name ?? null,
      recordedAt: proj?.repository_recorded_at ?? null,
      message: proj?.repository_url ? null : NOT_CONNECTED,
      connector: connector
        ? { key: connector.key, name: connector.name, status: connector.status, note: `The ${connector.name} connector is registered (status: ${connector.status}). This view does not call it, so commits and pull requests are not shown.` }
        : { key: null, name: null, status: 'not_registered', note: 'No GitHub connector is registered in Connectors, so no repository activity can be read.' },
      activity: 'Not shown: commits, branches and pull requests come only from a connected repository, and nothing here calls GitHub.',
      canRecord: canRecord(m),
    },
    files: {
      artifacts: artifacts.map((a) => ({ id: a.id, title: a.title, kind: a.kind, versions: a.versions, latestVersion: a.version, status: a.status, mime: a.mime_type,
        size: a.byte_size == null ? null : Number(a.byte_size), by: a.created_by_kind, at: a.version_at ?? a.created_at })),
      designAssets: designAssets.map((d) => ({ id: d.id, filename: d.filename, mime: d.mime_type, size: Number(d.size_bytes), note: d.note, by: d.by_name, at: d.created_at, href: `/api/studio-tools/design/assets/${d.id}` })),
      questionnaireFiles: questionnaireFiles.map((f) => ({ id: f.id, filename: f.filename, mime: f.mime_type, size: Number(f.size_bytes), questionKey: f.question_key, at: f.created_at, href: `/api/questionnaire-files/${f.id}` })),
    },
    agentActivity: {
      runs: runs.map((r) => ({ id: r.id, agent: r.agent_name, capability: r.capability, stage: r.stage, status: r.status, costMinor: Number(r.cost_minor), estimateMinor: Number(r.estimate_minor),
        model: r.model, provider: r.provider, refusalReason: r.refusal_reason, createdAt: r.created_at, startedAt: r.started_at, finishedAt: r.finished_at, durationMs: ms(r.started_at, r.finished_at),
        taskId: r.task_id, taskTitle: r.task_title })),
      total: { runs: totals?.n ?? 0, costMinor: Number(totals?.cost ?? 0) },
      currency: 'usd',
      note: 'Recorded agent runs on this project, newest first (up to 50). Cost is what the run recorded; fixture runs record 0.',
    },
  };
}

/** Owner or manager: record (https only) or clear the project's repository. */
export async function setRepository(ctx: Ctx, projectId: string, i: { url: string | null }) {
  let url: string | null = null;
  if (i.url !== null) {
    const raw = i.url.trim();
    const u = publicHttpsUrl(raw);
    if (!u || u.search || u.hash || u.pathname.length < 2) throw invalid('Enter the repository’s public https:// address, for example https://github.com/owner/repo, with no sign-in details or query.', { reason: 'url' });
    url = u.toString().replace(/\/$/, '');
  }
  return tx(ctx.db, async (c) => {
    const { p, m } = await projectScope(c, ctx, projectId);
    const action = url ? 'backend.repository.record' : 'backend.repository.clear';
    if (!canRecord(m)) {
      await audit(ctx.db, ctx, { action, subjectType: 'project', subjectId: p.id, outcome: 'denied', scope: { client_id: p.client_id }, metadata: { reason: 'role', role: m.role } });
      throw denied('Only the owner or a manager can record or clear the repository.', 'forbidden');
    }
    const cur = (await one<{ repository_url: string | null }>(c, `select repository_url from ops.projects where organization_id=$1 and id=$2 for update`, [m.organizationId, p.id]))!;
    if (cur.repository_url === url) return { url, unchanged: true };
    await c.query(`update ops.projects set repository_url=$3, repository_recorded_by=$4, repository_recorded_at=$5 where organization_id=$1 and id=$2`,
      [m.organizationId, p.id, url, url ? m.id : null, url ? ctx.now() : null]);
    await audit(c, ctx, { action, subjectType: 'project', subjectId: p.id, outcome: 'succeeded', scope: { client_id: p.client_id }, metadata: { from: cur.repository_url, to: url } });
    return { url, unchanged: false };
  });
}
