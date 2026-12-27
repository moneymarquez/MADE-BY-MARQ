// Shared iOS-style components for ops (#86), built from the approved
// mockups in docs/design/mockups (DESIGN.md section 3). Markup mirrors the
// mockup classes one to one (.nav → IosNavBar, .phone → PhoneBlock, .list /
// .row → InsetList / InsetRow, …) and ios.css carries the exact values.
// Behaviour stays with the screens that use these: the components only take
// handlers and links, they never call or contact anyone themselves.
import { useLayoutEffect, useRef, type ChangeEvent, type ReactNode } from 'react';
import './ios.css';
import { IosIcon, type IosIconName } from './ios-icons';
import wordmarkUrl from './assets/wordmark-charcoal.png';

export { IosIcon, type IosIconName };

type Act = { label: string; onClick?: () => void; href?: string; icon?: IosIconName; selected?: boolean; role?: 'tab'; controls?: string; testId?: string };

function ActButton({ a, className }: { a: Act; className: string }) {
  const inner = <>{a.icon ? <IosIcon name={a.icon} /> : null}{a.label}</>;
  const tab = a.role === 'tab' ? { role: 'tab', 'aria-selected': !!a.selected, ...(a.controls ? { 'aria-controls': a.controls } : {}) } : {};
  const cls = `${className}${a.selected ? ' on' : ''}`;
  if (a.href) return <a className={cls} href={a.href} data-testid={a.testId} {...tab}>{inner}</a>;
  return <button type="button" className={cls} onClick={a.onClick} data-testid={a.testId} {...tab}>{inner}</button>;
}

/** Mobile nav bar (44 high): blue ‹ back, centred title, blue text actions. Hidden from 1024px. */
export function IosNavBar({ title, back, actions = [] }: { title: string; back?: Act; actions?: Act[] }) {
  return (
    <div className="ios-nav">
      {back ? <ActButton a={{ ...back, icon: 'chevL' }} className="ios-nav-back" /> : <span />}
      <span className="ios-nav-title" aria-hidden="true">{title}</span>
      {actions.length ? <span className="ios-nav-end">{actions.map((a) => <ActButton key={a.label} a={a} className="ios-nav-action" />)}</span> : null}
    </div>
  );
}

/** Desktop top bar (64 high): wordmark, optional blue ‹ back, centred title + subtitle, toolbar buttons or tabs. Shown from 1024px. */
export function IosTopBar({ title, subtitle, back, tools = [], tabsLabel }: { title: string; subtitle?: string; back?: Act; tools?: Act[]; tabsLabel?: string }) {
  const tabs = tools.some((t) => t.role === 'tab');
  return (
    <div className="ios-top">
      <img className="ios-top-wm" src={wordmarkUrl} width={640} height={148} alt="Made by Marq" />
      {back ? <ActButton a={{ ...back, icon: 'chevL' }} className="ios-top-back" /> : null}
      <div className="ios-top-mid"><b>{title}</b>{subtitle ? <span>{subtitle}</span> : null}</div>
      <div className="ios-top-r" {...(tabs ? { role: 'tablist', 'aria-label': tabsLabel ?? title } : {})}>
        {tools.map((t) => <ActButton key={t.label} a={t} className="ios-tb" />)}
      </div>
    </div>
  );
}

/** Toolbar button (.tb): 34 high, fill background; `selected` is the dark tab state. */
export function ToolbarButton(props: Act) {
  return <ActButton a={props} className="ios-tb" />;
}

/** Lead header: eyebrow, large title, meta row (pills, found line, position). */
export function LeadHeader({ eyebrow, title, meta, position, titleId }: { eyebrow?: ReactNode; title: ReactNode; meta?: ReactNode; position?: ReactNode; titleId?: string }) {
  return (
    <div className="ios-head">
      {eyebrow ? <div className="ios-eyebrow">{eyebrow}</div> : null}
      <h1 className="ios-title" id={titleId}>{title}</h1>
      {meta || position ? <div className="ios-meta">{meta}{position ? <span className="ios-found ios-cnt">{position}</span> : null}</div> : null}
    </div>
  );
}

export function Pill({ children, dark }: { children: ReactNode; dark?: boolean }) {
  return <span className={`ios-pill${dark ? ' dark' : ''}`}>{children}</span>;
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`ios-card ${className}`.trim()}>{children}</div>;
}

/** External-link arrow, as in the mockups' `.ex` spans. */
const Ext = () => <IosIcon name="ext" />;

/**
 * Phone block: label, the number large (already formatted like
 * "(480) 818-4516" by formatPhone()), website link and the green Call
 * button (circle on mobile, "Call" pill on desktop). Number and Call are
 * plain tel: links, as today. With no phone, the existing "None on file"
 * state shows in the same block and there is no Call button.
 */
export function PhoneBlock({ label, phone, tel, website, websiteHref, none = 'None on file', callLabel = 'Call', onCall, extra }: {
  label: ReactNode; phone?: string | null; tel?: string | null; website?: string | null; websiteHref?: string | null; none?: ReactNode; callLabel?: string; onCall?: () => void; extra?: ReactNode;
}) {
  const href = tel ? `tel:${tel}` : null;
  return (
    <div className="ios-phone">
      <div style={{ minWidth: 0 }}>
        <div className="ios-phone-k">{label}</div>
        {phone && href ? <a className="ios-phone-n" href={href} onClick={onCall}>{phone}</a> : phone ? <span className="ios-phone-n">{phone}</span> : <div className="ios-phone-none">{none}</div>}
        {website && websiteHref ? <a className="ios-phone-w" href={websiteHref} target="_blank" rel="noopener noreferrer">{website}<Ext /></a> : null}
        {extra}
      </div>
      {href ? <a className="ios-call" href={href} onClick={onCall} aria-label={`${callLabel} ${phone ?? ''}`.trim()}><IosIcon name="phone" /><span className="ios-call-label" aria-hidden="true">{callLabel}</span></a> : null}
    </div>
  );
}

/** "Why call" label and sentence. */
export function WhyCall({ children, label = 'Why call' }: { children: ReactNode; label?: string }) {
  return <div className="ios-why"><div className="ios-why-k">{label}</div><p>{children}</p></div>;
}

/** Small uppercase section header with an optional count on the right. */
export function SectionHeader({ children, count, id }: { children: ReactNode; count?: ReactNode; id?: string }) {
  return <h2 className="ios-sec-h" id={id}><span>{children}</span>{count !== undefined && count !== null ? <b>{count}</b> : null}</h2>;
}

/** A section: header + content (an InsetList, a card, a WorkingGrid…). */
export function InsetSection({ title, count, children, footnote, className = '', id }: { title?: ReactNode; count?: ReactNode; children: ReactNode; footnote?: ReactNode; className?: string; id?: string }) {
  return (
    <section className={`ios-sec ${className}`.trim()} aria-labelledby={title && id ? `${id}-h` : undefined}>
      {title ? <SectionHeader count={count} id={id ? `${id}-h` : undefined}>{title}</SectionHeader> : null}
      {children}
      {footnote ? <p className="ios-foot">{footnote}</p> : null}
    </section>
  );
}

/** White grouped list. `icons` moves separators past the icon tiles; `fixed` keeps rows at exactly 44 / 62 high (Review card). */
export function InsetList({ children, icons, fixed, label }: { children: ReactNode; icons?: boolean; fixed?: boolean; label?: string }) {
  return <ul className={`ios-list${icons ? ' icons' : ''}${fixed ? ' fixed' : ''}`} aria-label={label}>{children}</ul>;
}

export type Tone = 'red' | 'org' | 'grn';

/** Rounded icon tile with a white glyph: red severe, orange lesser, green working. */
export function IconTile({ icon, tone }: { icon: IosIconName; tone: Tone }) {
  return <span className={`ios-ic ${tone}`}><IosIcon name={icon} /></span>;
}

/** "Source ↗": opens the existing source URL in a new tab. */
export function SourceLink({ href, label = 'Source' }: { href: string; label?: string }) {
  return <a className="ios-src" href={href} target="_blank" rel="noopener noreferrer">{label}<Ext /></a>;
}

/**
 * One row: [icon tile] [title + subtitle] … [trailing]. Trailing can be a
 * value, a link value, a Source link, a chevron or any node (row actions).
 * `href` makes the title a blue link; `onClick` makes the text block a button.
 */
export function InsetRow({ icon, tone, title, subtitle, value, valueHref, source, chevron, trailing, href, onClick, expanded, controls, testId }: {
  icon?: IosIconName; tone?: Tone; title: ReactNode; subtitle?: ReactNode; value?: ReactNode; valueHref?: string; source?: string | null;
  chevron?: boolean; trailing?: ReactNode; href?: string; onClick?: () => void; expanded?: boolean; controls?: string; testId?: string;
}) {
  const text = (
    <span className="ios-tx">
      <span className={`ios-tx-a${href ? ' link' : ''}`} style={{ display: 'block' }}>{title}</span>
      {subtitle ? <span className="ios-tx-b" style={{ display: 'block' }}>{subtitle}</span> : null}
    </span>
  );
  const lead = icon && tone ? <IconTile icon={icon} tone={tone} /> : null;
  const tail = (
    <>
      {value !== undefined && value !== null ? (valueHref
        ? <a className="ios-val link" href={valueHref} target="_blank" rel="noopener noreferrer">{value}<Ext /></a>
        : <span className="ios-val">{value}</span>) : null}
      {source ? <SourceLink href={source} /> : null}
      {trailing}
      {chevron ? <span className="ios-chev"><IosIcon name="chevR" /></span> : null}
    </>
  );
  if (href) {
    return <li className="ios-row" data-testid={testId}><a className="ios-row-btn" href={href} target="_blank" rel="noopener noreferrer">{lead}{text}<span className="ios-val link"><Ext /></span></a>{tail}</li>;
  }
  if (onClick) {
    return <li className="ios-row" data-testid={testId}><button type="button" className="ios-row-btn" onClick={onClick} aria-expanded={expanded} aria-controls={controls}>{lead}{text}{tail}</button></li>;
  }
  return <li className="ios-row" data-testid={testId}>{lead}{text}{tail}</li>;
}

/** What's working: mobile 2×2 check card; desktop rows with green tiles and values. */
export function WorkingList({ items, label }: { items: { label: string; icon: IosIconName; value?: ReactNode }[]; label?: string }) {
  return (
    <>
      <ul className="ios-okrow ios-ok-mobile" aria-label={label}>
        {items.map((i) => <li key={i.label} className="ios-oki"><span className="ios-ck"><IosIcon name="check" /></span>{i.label}</li>)}
      </ul>
      <div className="ios-ok-desktop">
        <InsetList icons fixed label={label}>
          {items.map((i) => <InsetRow key={i.label} icon={i.icon} tone="grn" title={i.label} value={i.value} />)}
        </InsetList>
      </div>
    </>
  );
}

/** Desktop info list (Owner / Website): label left, value right. */
export function InfoList({ rows }: { rows: { label: string; value: ReactNode; href?: string }[] }) {
  return (
    <div className="ios-info">
      {rows.map((r) => (
        <div key={r.label} className="ios-irow">
          <span>{r.label}</span>
          {r.href ? <a className="ios-irow-v link" href={r.href} target="_blank" rel="noopener noreferrer">{r.value}<Ext /></a> : <span className="ios-irow-v">{r.value}</span>}
        </div>
      ))}
    </div>
  );
}

/**
 * Notes box: NOTES header, a small status on the right and a real
 * multi-line textarea with the "Add a note…" placeholder. Saving is the
 * caller's job (#87); this only shows the text and the status it is given.
 */
export function NotesField({ id, value, onChange, onBlur, status, error, label = 'Notes', placeholder = 'Add a note…', disabled }: {
  id: string; value: string; onChange: (v: string) => void; onBlur?: () => void; status?: ReactNode; error?: boolean; label?: string; placeholder?: string; disabled?: boolean;
}) {
  // Grows with its text (no resize grip in the mockup); min-height is in CSS.
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const t = ref.current;
    if (!t) return;
    t.style.height = 'auto';
    t.style.height = `${t.scrollHeight}px`;
  }, [value]);
  return (
    <div className="ios-notes">
      <div className="ios-notes-h"><label htmlFor={id}>{label}</label><span className={`ios-notes-saved${error ? ' err' : ''}`} role="status" aria-live="polite">{status}</span></div>
      <textarea ref={ref} id={id} className="ios-notes-box" value={value} placeholder={placeholder} disabled={disabled} rows={2}
        onChange={(e: ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value)} onBlur={onBlur} />
    </div>
  );
}

/** Primary (dark) or secondary (white, hairline outline) button. */
export function IosButton({ kind = 'primary', icon, children, onClick, disabled, type = 'button', testId, ariaKeyShortcuts }: {
  kind?: 'primary' | 'secondary'; icon?: IosIconName; children: ReactNode; onClick?: () => void; disabled?: boolean; type?: 'button' | 'submit'; testId?: string; ariaKeyShortcuts?: string;
}) {
  return <button type={type} className={`ios-btn ${kind}`} onClick={onClick} disabled={disabled} data-testid={testId} aria-keyshortcuts={ariaKeyShortcuts}>{icon ? <IosIcon name={icon} /> : null}{children}</button>;
}

/** Bottom action bar, fixed: buttons centred; on desktop optional keyboard hints at both sides. Render an IosBarSpacer at the end of the content. */
export function BottomActionBar({ children, hintLeft, hintRight }: { children: ReactNode; hintLeft?: ReactNode; hintRight?: ReactNode }) {
  return (
    <div className="ios-bar">
      {hintLeft ? <span className="ios-kbd l">{hintLeft}</span> : null}
      <div className="ios-bar-acts">{children}</div>
      {hintRight ? <span className="ios-kbd">{hintRight}</span> : null}
    </div>
  );
}
export const IosBarSpacer = () => <div className="ios-bar-spacer" aria-hidden="true" />;

/** Login-style field group: label column + borderless input per row. Inputs keep every attribute passed (autocomplete, inputMode…). */
export function FieldGroup({ children }: { children: ReactNode }) {
  return <div className="ios-fields">{children}</div>;
}
export function FieldRow({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return <div className="ios-field"><label htmlFor={htmlFor}>{label}</label>{children}</div>;
}
