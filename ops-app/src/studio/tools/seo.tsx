import { NotBuilt, type ToolProps } from './shared';

// Seo Studio production tools (master brief §7). Owned by one workstream;
// replace NotBuilt with the real tools. projectId is set on a client's
// department page and absent on the global department dashboard.
export function SeoTools({ projectId }: ToolProps) {
  void projectId;
  return <NotBuilt dept="seo" items={['Technical audits with evidence (Lighthouse/PageSpeed)', 'Keyword rank and local Business Profile observations', 'Search Console and Analytics impressions, clicks and inquiries']} />;
}
