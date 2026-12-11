import { Row } from '../parts';

export interface ToolProps { dept: string; projectId?: string }

/** Honest placeholder used only until a department's tools are built. */
export function NotBuilt({ dept, items }: { dept: string; items: string[] }) {
  return (
    <section className="ws-section" aria-labelledby={`tools-${dept}`}>
      <h2 id={`tools-${dept}`}>Department tools</h2>
      <ul className="ws-rows ws-card">
        {items.map((t) => <li key={t}><Row title={t} support="Not available yet: the tool and its provider connection are not built or verified." end={<span className="ws-badge">Not built</span>} /></li>)}
      </ul>
    </section>
  );
}
