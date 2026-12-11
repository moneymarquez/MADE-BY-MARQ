import { useId, useState, type ReactNode } from 'react';
import {
  FONT_LABELS, PRESETS, WEIGHTS, describe, edit, find, idMaker, move, newElement, newId, newLayer,
  type DesignDoc, type Element, type ElementType, type FontKey, type Frame, type Layer, type Section, type Style,
} from './doc';

// Inspector: every manual edit is a plain form control (labelled, keyboard
// operable). Edits change the working copy only; nothing calls a model.
// `apply(next, key)` records the change for undo/redo (typing in one field
// is coalesced under one key).

export interface Asset { id: string; filename: string; questionKey: string; previewable: boolean; source?: 'questionnaire' | 'design'; note?: string | null; uploadedBy?: string | null; createdAt?: string; size?: number }
type Apply = (next: DesignDoc, key: string) => void;

const HEX = /^#[0-9A-Fa-f]{6}$/;

function Text({ label, value, onChange, area, max }: { label: string; value: string; onChange: (v: string) => void; area?: boolean; max: number }) {
  const id = useId();
  return (
    <div className={`dz-f${area ? ' wide' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {area ? <textarea id={id} value={value} maxLength={max} rows={3} onChange={(e) => onChange(e.target.value)} /> : <input id={id} value={value} maxLength={max} onChange={(e) => onChange(e.target.value)} />}
    </div>
  );
}

function Num({ label, value, min, max, step = 1, onChange, optional, unit }: { label: string; value: number | undefined; min: number; max: number; step?: number; onChange: (v: number | undefined) => void; optional?: boolean; unit?: string }) {
  const [raw, setRaw] = useState<string | null>(null);
  const id = useId();
  const shown = raw ?? (value === undefined ? '' : String(value));
  return (
    <div className="dz-f">
      <label htmlFor={id}>{label}{unit ? <span className="ws-muted"> ({unit})</span> : null}</label>
      <input id={id} type="number" inputMode="decimal" min={min} max={max} step={step} value={shown} placeholder={optional ? 'Auto' : undefined}
        onChange={(e) => {
          const s = e.target.value;
          setRaw(s);
          if (s === '') { if (optional) onChange(undefined); return; }
          const n = Number(s);
          if (Number.isFinite(n) && n >= min && n <= max) onChange(n);
        }}
        onBlur={() => setRaw(null)} />
    </div>
  );
}

function Color({ label, value, onChange, clearable }: { label: string; value: string | null | undefined; onChange: (v: string | undefined) => void; clearable?: string }) {
  const id = useId();
  const [raw, setRaw] = useState<string | null>(null);
  const v = value && HEX.test(value) ? value : null;
  return (
    <div className="dz-f">
      <span id={`${id}-l`}>{label}</span>
      <span className="dz-color">
        <input type="color" aria-labelledby={`${id}-l`} aria-describedby={`${id}-v`} value={(v ?? '#ffffff').toLowerCase()} onChange={(e) => { setRaw(null); onChange(e.target.value.toUpperCase()); }} />
        <input aria-label={`${label} code`} id={`${id}-v`} value={raw ?? v ?? ''} placeholder={clearable ?? '#RRGGBB'} maxLength={7}
          onChange={(e) => { const s = e.target.value.trim(); setRaw(s); if (HEX.test(s)) onChange(s.toUpperCase()); }} onBlur={() => setRaw(null)} />
        {clearable && v ? <button type="button" className="secondary sm" onClick={() => onChange(undefined)}>Clear</button> : null}
      </span>
    </div>
  );
}

function Pick<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  const id = useId();
  return (
    <div className="dz-f">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={String(value)} onChange={(e) => { const o = options.find(([k]) => String(k) === e.target.value); if (o) onChange(o[0]); }}>
        {options.map(([k, l]) => <option key={String(k)} value={String(k)}>{l}</option>)}
      </select>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <fieldset className="dz-group"><legend>{title}</legend><div className="dz-grid">{children}</div></fieldset>;
}

const fontOpts = (Object.keys(FONT_LABELS) as FontKey[]).map((k) => [k, FONT_LABELS[k]] as [FontKey, string]);
const weightOpts = WEIGHTS.map((w) => [w, String(w)] as [number, string]);
const alignOpts: Array<['left' | 'center' | 'right', string]> = [['left', 'Left'], ['center', 'Center'], ['right', 'Right']];

function assetOpts(assets: Asset[]): Array<[string, string]> {
  const kind = (a: Asset) => (a.source === 'design' ? 'designer upload' : a.questionKey === 'logo' ? 'client logo' : 'client photo');
  return [['', 'No image'], ...assets.map((a) => [`asset:${a.id}`, `${a.filename} (${kind(a)})${a.previewable ? '' : ', too large to preview'}`] as [string, string])];
}

function StyleFields({ style, set, text = true }: { style: Style; set: (patch: Partial<Style>, key: string) => void; text?: boolean }) {
  return (
    <>
      {text ? (
        <Group title="Typography">
          <Color label="Text color" value={style.color} clearable="Inherit" onChange={(v) => set({ color: v }, 'color')} />
          <Pick label="Font" value={style.font ?? ('' as FontKey)} options={[['' as FontKey, 'Document font'], ...fontOpts]} onChange={(v) => set({ font: v || undefined }, 'font')} />
          <Num label="Size" unit="px" value={style.size} min={8} max={160} optional onChange={(v) => set({ size: v }, 'size')} />
          <Pick label="Weight" value={style.weight ?? 0} options={[[0, 'Default'], ...weightOpts]} onChange={(v) => set({ weight: v || undefined }, 'weight')} />
          <Num label="Line height" value={style.lineHeight} min={0.8} max={3} step={0.05} optional onChange={(v) => set({ lineHeight: v }, 'lineHeight')} />
          <Pick label="Alignment" value={style.align ?? ('' as 'left')} options={[['' as 'left', 'Default'], ...alignOpts]} onChange={(v) => set({ align: v || undefined }, 'align')} />
        </Group>
      ) : (
        <Group title="Alignment">
          <Pick label="Alignment" value={style.align ?? ('' as 'left')} options={[['' as 'left', 'Default'], ...alignOpts]} onChange={(v) => set({ align: v || undefined }, 'align')} />
        </Group>
      )}
      <Group title="Color and shape">
        <Color label="Background" value={style.background} clearable="None" onChange={(v) => set({ background: v }, 'background')} />
        <Num label="Corner radius" unit="px" value={style.radius} min={0} max={120} optional onChange={(v) => set({ radius: v }, 'radius')} />
      </Group>
      <Group title="Spacing">
        <Num label="Padding top and bottom" unit="px" value={style.padY} min={0} max={240} optional onChange={(v) => set({ padY: v }, 'padY')} />
        <Num label="Padding left and right" unit="px" value={style.padX} min={0} max={240} optional onChange={(v) => set({ padX: v }, 'padX')} />
        <Num label="Space above" unit="px" value={style.marginTop} min={0} max={240} optional onChange={(v) => set({ marginTop: v }, 'marginTop')} />
        <Num label="Space below" unit="px" value={style.marginBottom} min={0} max={240} optional onChange={(v) => set({ marginBottom: v }, 'marginBottom')} />
      </Group>
      <Group title="Size and position">
        <Num label="Width" unit="% of the row" value={style.width} min={10} max={100} optional onChange={(v) => set({ width: v }, 'width')} />
        <Num label="Minimum height" unit="px" value={style.height} min={0} max={1600} optional onChange={(v) => set({ height: v }, 'height')} />
        <Num label="Move right" unit="px" value={style.offsetX} min={-400} max={400} optional onChange={(v) => set({ offsetX: v }, 'offsetX')} />
        <Num label="Move down" unit="px" value={style.offsetY} min={-400} max={400} optional onChange={(v) => set({ offsetY: v }, 'offsetY')} />
      </Group>
    </>
  );
}

/** The structure list: keyboard selection of any page, section, element,
 *  frame or layer (the same ids the preview outlines). */
export function Structure({ doc, part, selected, onSelect }: { doc: DesignDoc; part: string | null; selected: string | null; onSelect: (id: string) => void }) {
  const item = (id: string, label: string, depth: number) => (
    <li key={id}><button type="button" className={`dz-node d${depth}`} aria-pressed={selected === id} onClick={() => onSelect(id)}>{label}</button></li>
  );
  if (doc.kind === 'website') {
    const page = doc.pages.find((p) => p.id === part) ?? doc.pages[0]!;
    return (
      <ul className="dz-tree" aria-label="Page structure">
        {item(page.id, `Page: ${page.name}`, 0)}
        {page.sections.flatMap((s) => [item(s.id, `Section: ${s.name}`, 1), ...s.elements.map((e) => item(e.id, describe({ kind: 'element', page, section: s, element: e, index: 0 }), 2))])}
      </ul>
    );
  }
  const frames = part ? doc.frames.filter((f) => f.id === part) : doc.frames;
  return (
    <ul className="dz-tree" aria-label="Frames and layers">
      {frames.flatMap((f) => [item(f.id, `Frame: ${f.name}`, 0), ...[...f.layers].reverse().map((l) => item(l.id, `${l.hidden ? 'Hidden · ' : ''}${l.name} (${l.type})`, 1))])}
    </ul>
  );
}

export function Inspector({ doc, selected, apply, assets, onSelect }: { doc: DesignDoc; selected: string | null; apply: Apply; assets: Asset[]; onSelect: (id: string | null) => void }) {
  const [addType, setAddType] = useState<ElementType>('text');
  const [addLayer, setAddLayer] = useState<Layer['type']>('text');
  const f = find(doc, selected);
  if (!f) return <p className="ws-note">Select an element in the preview (edit mode on) or in the structure list to edit it.</p>;
  const k = (s: string) => `${selected}:${s}`;

  if (f.kind === 'page' && doc.kind === 'website') {
    const pi = doc.pages.findIndex((p) => p.id === f.page.id);
    return (
      <div className="dz-insp">
        <h3 className="ws-h3">{describe(f)}</h3>
        <Text label="Page name" max={60} value={f.page.name} onChange={(v) => apply(edit(doc, (d) => { if (d.kind === 'website') d.pages[pi]!.name = v || 'Page'; }), k('name'))} />
        <Group title="Document fonts">
          <Pick label="Heading font" value={doc.fonts.heading} options={fontOpts} onChange={(v) => apply(edit(doc, (d) => { if (d.kind === 'website') d.fonts.heading = v; }), 'fonts')} />
          <Pick label="Body font" value={doc.fonts.body} options={fontOpts} onChange={(v) => apply(edit(doc, (d) => { if (d.kind === 'website') d.fonts.body = v; }), 'fonts')} />
        </Group>
        <div className="ws-actions">
          <button type="button" className="secondary sm" onClick={() => {
            const next = edit(doc, (d) => { if (d.kind !== 'website') return; const sid = newId(d, 'section'); d.pages[pi]!.sections.push({ id: sid, name: 'New section', layout: 'stack', style: { padY: 48 }, elements: [{ ...newElement(d, 'headline'), id: newId(d, 'headline') }] }); });
            apply(next, 'add-section');
          }}>Add section</button>
        </div>
      </div>
    );
  }

  if (f.kind === 'section' && doc.kind === 'website') {
    const pi = doc.pages.findIndex((p) => p.id === f.page.id);
    const upd = (fn: (s: Section) => void, key: string) => apply(edit(doc, (d) => { if (d.kind === 'website') fn(d.pages[pi]!.sections[f.index]!); }), k(key));
    return (
      <div className="dz-insp">
        <h3 className="ws-h3">{describe(f)}</h3>
        <Text label="Section name" max={60} value={f.section.name} onChange={(v) => upd((s) => { s.name = v || 'Section'; }, 'name')} />
        <Pick label="Layout" value={f.section.layout} options={[['stack', 'Stacked'], ['split', 'Two columns (stacks on mobile)'], ['grid', 'Grid of cards']]} onChange={(v) => upd((s) => { s.layout = v; }, 'layout')} />
        <Group title="Colors">
          <Color label="Background" value={f.section.style.background} clearable="White" onChange={(v) => upd((s) => { s.style.background = v; }, 'bg')} />
          <Color label="Text color" value={f.section.style.color} clearable="Automatic" onChange={(v) => upd((s) => { s.style.color = v; }, 'color')} />
        </Group>
        <Group title="Spacing and alignment">
          <Num label="Padding top and bottom" unit="px" value={f.section.style.padY} min={0} max={240} optional onChange={(v) => upd((s) => { s.style.padY = v; }, 'padY')} />
          <Num label="Padding left and right" unit="px" value={f.section.style.padX} min={0} max={240} optional onChange={(v) => upd((s) => { s.style.padX = v; }, 'padX')} />
          <Num label="Minimum height" unit="px" value={f.section.style.height} min={0} max={1600} optional onChange={(v) => upd((s) => { s.style.height = v; }, 'height')} />
          <Pick label="Alignment" value={f.section.style.align ?? ('' as 'left')} options={[['' as 'left', 'Default'], ...alignOpts]} onChange={(v) => upd((s) => { s.style.align = v || undefined; }, 'align')} />
        </Group>
        <div className="dz-add">
          <Pick label="Add an element" value={addType} options={[['headline', 'Headline'], ['text', 'Text'], ['image', 'Image'], ['button', 'Button'], ['form', 'Form'], ['nav', 'Navigation']]} onChange={setAddType} />
          <button type="button" className="secondary sm" onClick={() => { const e = newElement(doc, addType); apply(edit(doc, (d) => { if (d.kind === 'website') d.pages[pi]!.sections[f.index]!.elements.push(e); }), 'add'); onSelect(e.id); }}>Add</button>
        </div>
        <div className="ws-actions">
          <button type="button" className="secondary sm" disabled={f.index === 0} onClick={() => apply(edit(doc, (d) => { if (d.kind === 'website') move(d.pages[pi]!.sections, f.index, f.index - 1); }), 'move')}>Move up</button>
          <button type="button" className="secondary sm" disabled={f.index === f.page.sections.length - 1} onClick={() => apply(edit(doc, (d) => { if (d.kind === 'website') move(d.pages[pi]!.sections, f.index, f.index + 1); }), 'move')}>Move down</button>
          <button type="button" className="danger sm" onClick={() => { apply(edit(doc, (d) => { if (d.kind === 'website') d.pages[pi]!.sections.splice(f.index, 1); }), 'delete'); onSelect(null); }}>Delete section</button>
        </div>
      </div>
    );
  }

  if (f.kind === 'element' && doc.kind === 'website') {
    const pi = doc.pages.findIndex((p) => p.id === f.page.id);
    const si = f.page.sections.findIndex((s) => s.id === f.section.id);
    const upd = (fn: (e: Element) => void, key: string) => apply(edit(doc, (d) => { if (d.kind === 'website') fn(d.pages[pi]!.sections[si]!.elements[f.index]!); }), k(key));
    const e = f.element;
    return (
      <div className="dz-insp">
        <h3 className="ws-h3">{describe(f)}</h3>
        <Group title="Content">
          {e.type === 'headline' ? <>
            <Text label="Headline text" area max={300} value={e.text} onChange={(v) => upd((x) => { if (x.type === 'headline') x.text = v; }, 'text')} />
            <Pick label="Level" value={e.level} options={[[1, 'Main headline (H1)'], [2, 'Section headline (H2)'], [3, 'Small headline (H3)']]} onChange={(v) => upd((x) => { if (x.type === 'headline') x.level = v as 1 | 2 | 3; }, 'level')} />
          </> : null}
          {e.type === 'text' ? <Text label="Text" area max={2000} value={e.text} onChange={(v) => upd((x) => { if (x.type === 'text') x.text = v; }, 'text')} /> : null}
          {e.type === 'button' ? <>
            <Text label="Button label" max={60} value={e.label} onChange={(v) => upd((x) => { if (x.type === 'button') x.label = v; }, 'label')} />
            <Text label="Link (#section, /page, https://, mailto: or tel:)" max={300} value={e.href} onChange={(v) => upd((x) => { if (x.type === 'button') x.href = v; }, 'href')} />
          </> : null}
          {e.type === 'image' ? <>
            <Pick label="Image (client and designer uploads)" value={e.src} options={assetOpts(assets)} onChange={(v) => upd((x) => { if (x.type === 'image') x.src = v; }, 'src')} />
            <Text label="Image description (alt text)" max={200} value={e.alt} onChange={(v) => upd((x) => { if (x.type === 'image') x.alt = v; }, 'alt')} />
            {!assets.length ? <p className="ws-note">No images yet: the client uploaded none in the onboarding questionnaire and none were uploaded here. Upload one under Images below.</p> : null}
          </> : null}
          {e.type === 'nav' ? <>
            <Text label="Brand name" max={80} value={e.brand} onChange={(v) => upd((x) => { if (x.type === 'nav') x.brand = v; }, 'brand')} />
            {e.links.map((l, i) => (
              <div key={i} className="dz-pair">
                <Text label={`Link ${i + 1} label`} max={40} value={l.label} onChange={(v) => upd((x) => { if (x.type === 'nav') x.links[i]!.label = v; }, `l${i}`)} />
                <Text label={`Link ${i + 1} target`} max={300} value={l.href} onChange={(v) => upd((x) => { if (x.type === 'nav') x.links[i]!.href = v; }, `h${i}`)} />
                <button type="button" className="secondary sm" onClick={() => upd((x) => { if (x.type === 'nav') x.links.splice(i, 1); }, 'rm')}>Remove link {i + 1}</button>
              </div>
            ))}
            {e.links.length < 8 ? <button type="button" className="secondary sm" onClick={() => upd((x) => { if (x.type === 'nav') x.links.push({ label: 'Link', href: '#' }); }, 'addlink')}>Add link</button> : null}
          </> : null}
          {e.type === 'form' ? <>
            {e.fields.map((fl, i) => (
              <div key={i} className="dz-pair">
                <Text label={`Field ${i + 1} label`} max={60} value={fl.label} onChange={(v) => upd((x) => { if (x.type === 'form') x.fields[i]!.label = v; }, `f${i}`)} />
                <Pick label={`Field ${i + 1} type`} value={fl.kind} options={[['text', 'Short text'], ['email', 'Email'], ['tel', 'Phone'], ['textarea', 'Long text']]} onChange={(v) => upd((x) => { if (x.type === 'form') x.fields[i]!.kind = v; }, `k${i}`)} />
                <button type="button" className="secondary sm" onClick={() => upd((x) => { if (x.type === 'form') x.fields.splice(i, 1); }, 'rm')}>Remove field {i + 1}</button>
              </div>
            ))}
            {e.fields.length < 8 ? <button type="button" className="secondary sm" onClick={() => upd((x) => { if (x.type === 'form') x.fields.push({ label: 'New field', kind: 'text' }); }, 'addfield')}>Add field</button> : null}
            <Text label="Submit button label" max={40} value={e.submit} onChange={(v) => upd((x) => { if (x.type === 'form') x.submit = v; }, 'submit')} />
          </> : null}
        </Group>
        <StyleFields style={e.style} text={e.type !== 'image'} set={(patch, key) => upd((x) => { x.style = { ...x.style, ...patch }; for (const [kk, vv] of Object.entries(x.style)) if (vv === undefined) delete (x.style as Record<string, unknown>)[kk]; }, key)} />
        <div className="ws-actions">
          <button type="button" className="secondary sm" disabled={f.index === 0} onClick={() => apply(edit(doc, (d) => { if (d.kind === 'website') move(d.pages[pi]!.sections[si]!.elements, f.index, f.index - 1); }), 'move')}>Move up</button>
          <button type="button" className="secondary sm" disabled={f.index === f.section.elements.length - 1} onClick={() => apply(edit(doc, (d) => { if (d.kind === 'website') move(d.pages[pi]!.sections[si]!.elements, f.index, f.index + 1); }), 'move')}>Move down</button>
          <button type="button" className="secondary sm" onClick={() => { const id = newId(doc, e.type); apply(edit(doc, (d) => { if (d.kind === 'website') d.pages[pi]!.sections[si]!.elements.splice(f.index + 1, 0, { ...JSON.parse(JSON.stringify(e)), id }); }), 'dup'); onSelect(id); }}>Duplicate</button>
          <button type="button" className="danger sm" onClick={() => { apply(edit(doc, (d) => { if (d.kind === 'website') d.pages[pi]!.sections[si]!.elements.splice(f.index, 1); }), 'delete'); onSelect(f.section.id); }}>Delete</button>
        </div>
      </div>
    );
  }

  if (f.kind === 'frame' && doc.kind !== 'website') {
    const upd = (fn: (fr: Frame) => void, key: string) => apply(edit(doc, (d) => { if (d.kind !== 'website') fn(d.frames[f.index]!); }), k(key));
    return (
      <div className="dz-insp">
        <h3 className="ws-h3">{describe(f)}</h3>
        <Text label="Frame name" max={60} value={f.frame.name} onChange={(v) => upd((fr) => { fr.name = v || 'Frame'; }, 'name')} />
        <Group title="Size">
          <Pick label="Standard size" value={f.frame.preset} options={Object.entries(PRESETS).map(([key, p]) => [key, p.label] as [string, string])}
            onChange={(v) => upd((fr) => { fr.preset = v; const p = PRESETS[v]!; if (p.width) { fr.width = p.width; fr.height = p.height; } }, 'preset')} />
          <Num label="Width" unit="px" value={f.frame.width} min={16} max={4000} onChange={(v) => v !== undefined && upd((fr) => { fr.width = v; fr.preset = 'custom'; }, 'w')} />
          <Num label="Height" unit="px" value={f.frame.height} min={16} max={4000} onChange={(v) => v !== undefined && upd((fr) => { fr.height = v; fr.preset = 'custom'; }, 'h')} />
          <Color label="Background" value={f.frame.background} onChange={(v) => v && upd((fr) => { fr.background = v; }, 'bg')} />
        </Group>
        <div className="dz-add">
          <Pick label="Add a layer" value={addLayer} options={[['text', 'Text'], ['rect', 'Rectangle'], ['ellipse', 'Ellipse'], ['image', 'Image'], ['cta', 'Call to action']]} onChange={setAddLayer} />
          <button type="button" className="secondary sm" onClick={() => { const l = newLayer(doc, f.frame, addLayer); apply(edit(doc, (d) => { if (d.kind !== 'website') d.frames[f.index]!.layers.push(l); }), 'add'); onSelect(l.id); }}>Add</button>
        </div>
        <div className="ws-actions">
          <button type="button" className="secondary sm" onClick={() => {
            const next = edit(doc, (d) => { if (d.kind === 'website') return; const nid = idMaker(d); const copy = JSON.parse(JSON.stringify(f.frame)) as Frame; copy.id = nid('frame'); copy.name = `${f.frame.name} copy`.slice(0, 60);
              copy.layers = copy.layers.map((l) => ({ ...l, id: nid(l.type) })); d.frames.splice(f.index + 1, 0, copy); });
            apply(next, 'dup');
          }} disabled={doc.frames.length >= 12}>Duplicate frame</button>
          <button type="button" className="danger sm" disabled={doc.frames.length <= 1} onClick={() => { apply(edit(doc, (d) => { if (d.kind !== 'website') d.frames.splice(f.index, 1); }), 'delete'); onSelect(null); }}>Delete frame</button>
        </div>
      </div>
    );
  }

  if (f.kind === 'layer' && doc.kind !== 'website') {
    const fi = doc.frames.findIndex((x) => x.id === f.frame.id);
    const l = f.layer;
    const upd = (patch: Partial<Layer>, key: string) => apply(edit(doc, (d) => { if (d.kind !== 'website') Object.assign(d.frames[fi]!.layers[f.index]!, patch); }), k(key));
    const hasText = l.type === 'text' || l.type === 'cta';
    return (
      <div className="dz-insp">
        <h3 className="ws-h3">{describe(f)}</h3>
        <Text label="Layer name" max={60} value={l.name} onChange={(v) => upd({ name: v || 'Layer' }, 'name')} />
        <div className="dz-switchrow">
          <span id={`vis-${l.id}`}>Visible</span>
          <button type="button" role="switch" className="dz-switch" aria-labelledby={`vis-${l.id}`} aria-checked={!l.hidden} onClick={() => upd({ hidden: !l.hidden }, 'hidden')} />
        </div>
        {hasText ? (
          <Group title="Text">
            <Text label="Text" area max={500} value={l.text} onChange={(v) => upd({ text: v }, 'text')} />
            <Pick label="Font" value={l.font} options={fontOpts} onChange={(v) => upd({ font: v }, 'font')} />
            <Num label="Size" unit="px" value={l.size} min={4} max={600} onChange={(v) => v !== undefined && upd({ size: v }, 'size')} />
            <Pick label="Weight" value={l.weight} options={weightOpts} onChange={(v) => upd({ weight: v }, 'weight')} />
            <Color label="Text color" value={l.color} onChange={(v) => v && upd({ color: v }, 'color')} />
            <Pick label="Alignment" value={l.align} options={alignOpts} onChange={(v) => upd({ align: v }, 'align')} />
          </Group>
        ) : null}
        {l.type === 'image' ? (
          <Group title="Image">
            <Pick label="Image (client and designer uploads)" value={l.src} options={assetOpts(assets)} onChange={(v) => upd({ src: v }, 'src')} />
            <Text label="Image description (alt text)" max={200} value={l.alt} onChange={(v) => upd({ alt: v }, 'alt')} />
            <Pick label="Fit" value={l.fit} options={[['cover', 'Fill the box (crop)'], ['contain', 'Fit inside the box']]} onChange={(v) => upd({ fit: v }, 'fit')} />
          </Group>
        ) : null}
        <Group title="Position and size">
          <Num label="X" unit="px" value={l.x} min={-4000} max={8000} onChange={(v) => v !== undefined && upd({ x: v }, 'x')} />
          <Num label="Y" unit="px" value={l.y} min={-4000} max={8000} onChange={(v) => v !== undefined && upd({ y: v }, 'y')} />
          <Num label="Width" unit="px" value={l.w} min={1} max={8000} onChange={(v) => v !== undefined && upd({ w: v }, 'w')} />
          <Num label="Height" unit="px" value={l.h} min={1} max={8000} onChange={(v) => v !== undefined && upd({ h: v }, 'h')} />
          <Num label="Rotation" unit="degrees" value={l.rotation} min={-360} max={360} onChange={(v) => v !== undefined && upd({ rotation: v }, 'rot')} />
          <Num label="Opacity" unit="0 to 1" value={l.opacity} min={0} max={1} step={0.05} onChange={(v) => v !== undefined && upd({ opacity: v }, 'op')} />
        </Group>
        {l.type !== 'text' ? (
          <Group title="Fill and outline">
            {l.type !== 'image' ? <Color label="Fill" value={l.fill} clearable="None" onChange={(v) => upd({ fill: v ?? null }, 'fill')} /> : null}
            <Color label="Outline color" value={l.stroke} clearable="None" onChange={(v) => upd({ stroke: v ?? null }, 'stroke')} />
            <Num label="Outline width" unit="px" value={l.strokeWidth} min={0} max={100} onChange={(v) => v !== undefined && upd({ strokeWidth: v }, 'sw')} />
            {l.type !== 'ellipse' ? <Num label="Corner radius" unit="px" value={l.radius} min={0} max={2000} onChange={(v) => v !== undefined && upd({ radius: v }, 'radius')} /> : null}
          </Group>
        ) : null}
        <div className="ws-actions">
          <button type="button" className="secondary sm" disabled={f.index === f.frame.layers.length - 1} onClick={() => apply(edit(doc, (d) => { if (d.kind !== 'website') move(d.frames[fi]!.layers, f.index, f.index + 1); }), 'move')}>Bring forward</button>
          <button type="button" className="secondary sm" disabled={f.index === 0} onClick={() => apply(edit(doc, (d) => { if (d.kind !== 'website') move(d.frames[fi]!.layers, f.index, f.index - 1); }), 'move')}>Send backward</button>
          <button type="button" className="secondary sm" onClick={() => { const id = newId(doc, l.type); apply(edit(doc, (d) => { if (d.kind !== 'website') d.frames[fi]!.layers.splice(f.index + 1, 0, { ...l, id, name: `${l.name} copy`, x: l.x + 20, y: l.y + 20 }); }), 'dup'); onSelect(id); }}>Duplicate</button>
          <button type="button" className="danger sm" onClick={() => { apply(edit(doc, (d) => { if (d.kind !== 'website') d.frames[fi]!.layers.splice(f.index, 1); }), 'delete'); onSelect(f.frame.id); }}>Delete</button>
        </div>
      </div>
    );
  }
  return null;
}
