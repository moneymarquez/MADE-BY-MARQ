import { useState } from 'react';
import type { ToolProps } from './shared';
import { SeoAudits } from './seo/audits';
import { SeoCompetitors } from './seo/competitors';
import { SeoDashboard } from './seo/dashboard';
import { SeoKeywords } from './seo/keywords';
import { SeoLocal } from './seo/local';
import { SeoOverview } from './seo/overview';
import { SeoPages } from './seo/pages';
import { SeoPerformance } from './seo/performance';

// SEO Studio production tools (master brief §7 SEO Studio; run 2 WS G).
// On a client's SEO page (projectId set): Overview, Audits, Keywords, Local
// SEO, Pages, Competitors, Performance. On the global SEO dashboard: issues,
// attention, filters and client progress across clients. Every figure comes
// from /api/studio-tools/seo and is counted from recorded rows; nothing is
// estimated, and real sites without a verified provider say "Not measured".

const TABS = [
  ['overview', 'Overview'], ['audits', 'Audits'], ['keywords', 'Keywords'], ['local', 'Local SEO'], ['pages', 'Pages'], ['competitors', 'Competitors'], ['performance', 'Performance'],
] as const;
type Tab = (typeof TABS)[number][0];

export function SeoTools({ projectId }: ToolProps) {
  if (!projectId) return <SeoDashboard />;
  return <SeoProject projectId={projectId} />;
}

function SeoProject({ projectId }: { projectId: string }) {
  const initial = (typeof location !== 'undefined' ? location.hash.replace('#', '') : '') as Tab;
  const [tab, setTab] = useState<Tab>(TABS.some(([k]) => k === initial) ? initial : 'overview');
  const go = (t: string) => {
    setTab(t as Tab);
    if (typeof history !== 'undefined') history.replaceState(history.state, '', `#${t}`);
  };
  return (
    <section className="seo" aria-labelledby="seo-tools-h">
      <h2 id="seo-tools-h" style={{ margin: 0 }}>SEO tools</h2>
      <div className="ws-tabs" role="group" aria-label="SEO tools section">
        {TABS.map(([k, l]) => <button key={k} type="button" aria-pressed={tab === k} onClick={() => go(k)}>{l}</button>)}
      </div>
      {tab === 'overview' ? <SeoOverview projectId={projectId} go={go} />
        : tab === 'audits' ? <SeoAudits projectId={projectId} />
          : tab === 'keywords' ? <SeoKeywords projectId={projectId} />
            : tab === 'local' ? <SeoLocal projectId={projectId} />
              : tab === 'pages' ? <SeoPages projectId={projectId} />
                : tab === 'competitors' ? <SeoCompetitors projectId={projectId} />
                  : <SeoPerformance projectId={projectId} />}
    </section>
  );
}
