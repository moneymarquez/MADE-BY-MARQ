import { useEffect, useRef, useState } from 'react';

// The sandboxed preview. The server renders the design to a self-contained
// HTML document (escaped text, no scripts, its own CSP, images as data:
// URIs of the client's uploads); it is shown through srcdoc in an iframe
// sandboxed WITHOUT allow-scripts (so nothing in it can run) and with
// allow-same-origin only so this page can outline the selected element,
// mark elements with open feedback and turn a click into a selection.
// Links and forms inside never navigate or submit.

export const DEVICES = [
  { key: 'mobile', label: 'Mobile', width: 375 },
  { key: 'tablet', label: 'Tablet', width: 768 },
  { key: 'desktop', label: 'Desktop', width: 1280 },
] as const;
export type DeviceKey = (typeof DEVICES)[number]['key'];

export function PreviewFrame({ html, device, title, editMode = false, selectedId = null, feedbackIds = [], onSelect, maxHeight = 2400 }: {
  html: string | null; device: DeviceKey; title: string; editMode?: boolean; selectedId?: string | null; feedbackIds?: string[];
  onSelect?: (id: string) => void; maxHeight?: number;
}) {
  const width = DEVICES.find((d) => d.key === device)!.width;
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [avail, setAvail] = useState(0);
  const [height, setHeight] = useState(600);
  const [loaded, setLoaded] = useState(0);
  const pick = useRef(onSelect);
  const editRef = useRef(editMode);
  useEffect(() => { pick.current = onSelect; editRef.current = editMode; });
  // Re-measure the content height when the device width changes.
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const doc = frame.current?.contentDocument;
      if (doc?.documentElement) setHeight(Math.min(maxHeight, Math.max(320, doc.documentElement.scrollHeight)));
    });
    return () => cancelAnimationFrame(id);
  }, [width, maxHeight]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setAvail(el.clientWidth));
    ro.observe(el);
    setAvail(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // Wire the loaded document: measure, block navigation, select on click.
  const onLoad = () => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    setHeight(Math.min(maxHeight, Math.max(320, doc.documentElement.scrollHeight)));
    doc.addEventListener('click', (e) => {
      e.preventDefault();
      if (!editRef.current) return;
      const t = (e.target as Element | null)?.closest?.('[data-el]');
      const id = t?.getAttribute('data-el');
      if (id) pick.current?.(id);
    }, true);
    doc.addEventListener('submit', (e) => e.preventDefault(), true);
    setLoaded((n) => n + 1);
  };

  // Edit mode class, selection outline and feedback marks (no re-render).
  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!doc?.body) return;
    doc.body.classList.toggle('mbm-edit', editMode);
    doc.querySelectorAll('[data-selected]').forEach((n) => n.removeAttribute('data-selected'));
    doc.querySelectorAll('[data-feedback]').forEach((n) => n.removeAttribute('data-feedback'));
    const byId = (id: string) => Array.from(doc.querySelectorAll('[data-el]')).filter((n) => n.getAttribute('data-el') === id);
    for (const id of feedbackIds) byId(id).forEach((n) => n.setAttribute('data-feedback', ''));
    if (selectedId) byId(selectedId).forEach((n) => n.setAttribute('data-selected', ''));
  }, [editMode, selectedId, feedbackIds.join(','), loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const scale = avail ? Math.min(1, avail / width) : 1;
  return (
    <div ref={box} className="dz-stage" style={{ height: html ? Math.ceil(height * scale) + 2 : 200 }}>
      {html ? (
        <iframe
          ref={frame}
          title={title}
          srcDoc={html}
          sandbox="allow-same-origin"
          referrerPolicy="no-referrer"
          onLoad={onLoad}
          style={{ width, height, transform: `scale(${scale})`, left: avail > width ? (avail - width) / 2 : 0 }}
        />
      ) : <p className="ws-note" role="status">Rendering the preview…</p>}
    </div>
  );
}
