import { NotBuilt, type ToolProps } from './shared';

// Backend Studio production tools (master brief §7). Owned by one workstream;
// replace NotBuilt with the real tools. projectId is set on a client's
// department page and absent on the global department dashboard.
export function BackendTools({ projectId }: ToolProps) {
  void projectId;
  return <NotBuilt dept="backend" items={['System health, environments and deployments', 'Integration setup checklists (payments, calendars, CRM)', 'Test progress and cost management']} />;
}
