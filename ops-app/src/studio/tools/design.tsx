import { useEffect, useState } from 'react';
import { navigate } from '../../lib';
import type { ToolProps } from './shared';
import { DesignDashboard } from './design/Dashboard';
import { DesignEditor } from './design/Editor';
import './design/design.css';

// Design Studio production tools (master brief §6 mockups, §7 Design
// Studio; run 2 WS-D). On the global Design dashboard (no projectId): every
// design document across the clients you can see. On a client's Design
// page (projectId): that client's designs. `?design=<id>` opens the editor
// in place on either page.

const readDesign = () => {
  const v = new URLSearchParams(window.location.search).get('design');
  return v && /^[0-9a-f-]{36}$/i.test(v) ? v : null;
};

export function DesignTools({ projectId }: ToolProps) {
  const [open, setOpen] = useState<string | null>(readDesign);
  useEffect(() => {
    const f = () => setOpen(readDesign());
    window.addEventListener('popstate', f);
    return () => window.removeEventListener('popstate', f);
  }, []);
  if (open) return <DesignEditor id={open} onClose={() => navigate(window.location.pathname)} />;
  return <DesignDashboard projectId={projectId} />;
}
