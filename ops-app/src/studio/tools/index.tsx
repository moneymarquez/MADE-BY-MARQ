import { AutomationTools } from './automation';
import { BackendTools } from './backend';
import { DesignTools } from './design';
import { MarketingTools } from './marketing';
import { SeoTools } from './seo';
import type { ToolProps } from './shared';

// One file per department so each department's tools are built and owned
// separately (run 2). The Studio pages render <DepartmentTools/> on the
// client department page (with projectId) and on the global dashboard.
export function DepartmentTools(p: ToolProps) {
  switch (p.dept) {
    case 'design': return <DesignTools {...p} />;
    case 'marketing': return <MarketingTools {...p} />;
    case 'seo': return <SeoTools {...p} />;
    case 'backend': return <BackendTools {...p} />;
    case 'automation': return <AutomationTools {...p} />;
    default: return null;
  }
}
