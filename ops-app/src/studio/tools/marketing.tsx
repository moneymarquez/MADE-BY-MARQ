import { NotBuilt, type ToolProps } from './shared';

// Marketing Studio production tools (master brief §7). Owned by one workstream;
// replace NotBuilt with the real tools. projectId is set on a client's
// department page and absent on the global department dashboard.
export function MarketingTools({ projectId }: ToolProps) {
  void projectId;
  return <NotBuilt dept="marketing" items={['Campaign readiness (strategy, creative, account, tracking, budget authorization)', 'Spend, leads, cost per lead and attributed revenue (7/30/90 days)', 'Creative versions with rationale and approval']} />;
}
