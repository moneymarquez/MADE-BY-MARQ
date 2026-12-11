import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { TYPE_TEXT, type GNode, type Graph, type NodeType } from './graph';

// The workflow canvas (SVG): drag nodes, drag the background to pan, zoom
// with the buttons or Ctrl/⌘ + wheel, connect two nodes with "Connect".
// Every node is also a focusable button: Enter selects it, arrow keys move
// it. The list view (ListView) is the same graph as a keyboard-first list.

const TYPE_COLOR: Record<NodeType, string> = { trigger: '#1f7a3a', condition: '#1f4fd1', action: '#8a6100', ai_step: '#6b3fa0', wait: '#6b6b70', human_approval: '#b4451f' };
const W = 168;
const H = 58;
const VIEW_W = 1000;
const VIEW_H = 380;

export function Canvas({ graph, selected, onSelect, onMove, onConnect, readOnly, flagged }: {
  graph: Graph; selected: string | null; onSelect: (k: string) => void; onMove: (k: string, x: number, y: number) => void; onConnect: (from: string, to: string) => void; readOnly: boolean; flagged: Set<string>;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [view, setView] = useState(() => fitView(graph));
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const drag = useRef<{ kind: 'node' | 'pan'; key?: string; sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);
  const [msg, setMsg] = useState('');

  const toSvg = (cx: number, cy: number) => {
    const s = svg.current;
    const m = s?.getScreenCTM();
    if (!s || !m) return { x: cx, y: cy };
    const p = new DOMPoint(cx, cy).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  };
  const fit = () => setView(fitView(graph));
  useEffect(() => {
    const s = svg.current;
    if (!s) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setView((v) => ({ ...v, scale: Math.min(2.5, Math.max(0.25, v.scale * (e.deltaY < 0 ? 1.1 : 0.9))) }));
    };
    s.addEventListener('wheel', wheel, { passive: false });
    return () => s.removeEventListener('wheel', wheel);
  }, []);

  const pick = (k: string) => {
    if (connecting) {
      if (!connectFrom) { setConnectFrom(k); setMsg(`Connecting from ${label(k)}. Now choose the step it leads to.`); return; }
      if (k !== connectFrom) onConnect(connectFrom, k);
      setConnectFrom(null);
      setConnecting(false);
      setMsg('');
      return;
    }
    onSelect(k);
  };
  const label = (k: string) => graph.nodes.find((n) => n.key === k)?.label ?? k;

  const down = (e: PointerEvent, key?: string) => {
    e.stopPropagation();
    const p = toSvg(e.clientX, e.clientY);
    const n = key ? graph.nodes.find((x) => x.key === key) : null;
    drag.current = n ? { kind: 'node', key, sx: p.x, sy: p.y, ox: n.x, oy: n.y, moved: false } : { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y, moved: false };
    svg.current?.setPointerCapture?.(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'node') {
      const p = toSvg(e.clientX, e.clientY);
      if (Math.abs(p.x - d.sx) + Math.abs(p.y - d.sy) > 3) d.moved = true;
      if (d.moved && !readOnly && !connecting) onMove(d.key!, Math.round((d.ox + p.x - d.sx) / 10) * 10, Math.round((d.oy + p.y - d.sy) / 10) * 10);
    } else {
      const dx = e.clientX - d.sx;
      const dy = e.clientY - d.sy;
      if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
      const rect = svg.current?.getBoundingClientRect();
      const k = rect ? VIEW_W / view.scale / rect.width : 1;
      setView((v) => ({ ...v, x: d.ox - dx * k, y: d.oy - dy * k }));
    }
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.kind === 'node' && !d.moved) pick(d.key!);
  };
  const keyNode = (e: KeyboardEvent, n: GNode) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(n.key); return; }
    if (readOnly) return;
    const step = e.shiftKey ? 50 : 20;
    const dm: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const m = dm[e.key];
    if (m) { e.preventDefault(); onMove(n.key, n.x + m[0], n.y + m[1]); }
  };

  const byKey = new Map(graph.nodes.map((n) => [n.key, n]));
  return (
    <div className="et-canvas-wrap">
      <div className="et-tools" role="toolbar" aria-label="Canvas tools">
        <button type="button" className="secondary sm" onClick={() => setView((v) => ({ ...v, scale: Math.min(2.5, v.scale * 1.2) }))}>Zoom in</button>
        <button type="button" className="secondary sm" onClick={() => setView((v) => ({ ...v, scale: Math.max(0.25, v.scale / 1.2) }))}>Zoom out</button>
        <button type="button" className="secondary sm" onClick={fit}>Fit</button>
        {!readOnly ? <button type="button" className="secondary sm" aria-pressed={connecting} onClick={() => { setConnecting(!connecting); setConnectFrom(null); setMsg(connecting ? '' : 'Choose the step to connect from.'); }}>{connecting ? 'Cancel connect' : 'Connect'}</button> : null}
      </div>
      <svg ref={svg} className={`et-canvas${connecting ? ' connecting' : ''}`} viewBox={`${view.x} ${view.y} ${VIEW_W / view.scale} ${VIEW_H / view.scale}`} preserveAspectRatio="xMinYMin meet"
        role="group" aria-label="Workflow canvas" onPointerDown={(e) => down(e)} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null; }}>
        <defs>
          <marker id="et-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#8d8d93" /></marker>
        </defs>
        {graph.edges.map((e, i) => {
          const a = byKey.get(e.from);
          const b = byKey.get(e.to);
          if (!a || !b) return null;
          const x1 = a.x + W; const y1 = a.y + H / 2; const x2 = b.x; const y2 = b.y + H / 2;
          const mx = (x1 + x2) / 2;
          return (
            <g key={`${e.from}-${e.to}-${i}`} aria-hidden="true">
              <path className="et-edge" d={`M${x1} ${y1}C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`} markerEnd="url(#et-arrow)" />
              {e.branch ? <text className="et-edge-label" x={mx} y={(y1 + y2) / 2 - 6} textAnchor="middle">{e.branch === 'true' ? 'yes' : 'no'}</text> : null}
            </g>
          );
        })}
        {graph.nodes.map((n) => (
          <g key={n.key} className={`et-node${selected === n.key ? ' sel' : ''}${flagged.has(n.key) ? ' rev' : ''}`} transform={`translate(${n.x} ${n.y})`} tabIndex={0} role="button"
            aria-pressed={selected === n.key} aria-label={`${n.label}, ${TYPE_TEXT[n.type]}${flagged.has(n.key) ? ', has open revisions' : ''}`}
            onPointerDown={(e) => down(e, n.key)} onKeyDown={(e) => keyNode(e, n)}>
            <rect width={W} height={H} rx={10} />
            <rect className="bar" width={5} height={H} rx={2} fill={TYPE_COLOR[n.type]} />
            <text x={14} y={24}>{n.label.length > 20 ? `${n.label.slice(0, 19)}…` : n.label}</text>
            <text className="t" x={14} y={42}>{TYPE_TEXT[n.type]}{flagged.has(n.key) ? ' · revision' : ''}</text>
          </g>
        ))}
      </svg>
      <p className="et-hint" role="status">{msg || 'Drag a step to move it, drag the background to pan. Ctrl or ⌘ + scroll zooms. Arrow keys move the focused step.'}</p>
    </div>
  );
}

/** The same graph as a list: every action is a regular button or field. */
export function ListView({ graph, selected, onSelect }: { graph: Graph; selected: string | null; onSelect: (k: string) => void }) {
  const label = (k: string) => graph.nodes.find((n) => n.key === k)?.label ?? k;
  return (
    <ol className="et-steps" aria-label="Workflow steps">
      {graph.nodes.map((n) => {
        const out = graph.edges.filter((e) => e.from === n.key);
        return (
          <li key={n.key}>
            <div className="head">
              <span className="title">{n.label}</span>
              <button type="button" className="secondary sm" aria-pressed={selected === n.key} aria-label={`Edit step ${n.label}`} onClick={() => onSelect(n.key)}>{selected === n.key ? 'Editing' : 'Edit'}</button>
            </div>
            <span className="detail">{TYPE_TEXT[n.type]}{out.length ? ` · leads to ${out.map((e) => `${label(e.to)}${e.branch ? ` (${e.branch === 'true' ? 'yes' : 'no'})` : ''}`).join(', ')}` : ' · last step'}</span>
          </li>
        );
      })}
    </ol>
  );
}

function fitView(graph: Graph) {
  if (!graph.nodes.length) return { x: 0, y: 0, scale: 1 };
  const minX = Math.min(...graph.nodes.map((n) => n.x)) - 30;
  const minY = Math.min(...graph.nodes.map((n) => n.y)) - 30;
  const maxX = Math.max(...graph.nodes.map((n) => n.x + W)) + 30;
  const maxY = Math.max(...graph.nodes.map((n) => n.y + H)) + 30;
  return { x: minX, y: minY, scale: Math.min(2, Math.max(0.3, Math.min(VIEW_W / (maxX - minX), VIEW_H / (maxY - minY)))) };
}
