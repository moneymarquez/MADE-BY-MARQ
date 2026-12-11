import { NotBuilt, type ToolProps } from './shared';

// Automation Studio production tools (master brief §7). Owned by one workstream;
// replace NotBuilt with the real tools. projectId is set on a client's
// department page and absent on the global department dashboard.
export function AutomationTools({ projectId }: ToolProps) {
  void projectId;
  return <NotBuilt dept="automation" items={['Workflow canvas with node-level instructions', 'Receptionist configuration and test conversations', 'Execution history, errors and costs']} />;
}
