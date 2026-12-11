import { NotBuilt, type ToolProps } from './shared';

// Design Studio production tools (master brief §7). Owned by one workstream;
// replace NotBuilt with the real tools. projectId is set on a client's
// department page and absent on the global department dashboard.
export function DesignTools({ projectId }: ToolProps) {
  void projectId;
  return <NotBuilt dept="design" items={['Live website preview (mobile, tablet, desktop) and visual editor', 'Element-level feedback and revision queue', 'Editable logo, brand and social layers']} />;
}
