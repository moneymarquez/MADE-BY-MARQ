// Gallery of the shared iOS components (#86) for review and screenshots.
// Content is the approved mockups' own sample text (docs/design/mockups);
// nothing here talks to an API. Not part of the ops build or any deploy.
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter/index.css';
import {
  BottomActionBar, FieldGroup, FieldRow, InfoList, InsetList, InsetRow, InsetSection, IosBarSpacer, IosButton, IosNavBar, IosTopBar,
  LeadHeader, NotesField, PhoneBlock, Pill, ToolbarButton, WhyCall, WorkingList,
} from '../src/ui/ios';

const noop = () => {};

function Gallery() {
  const [note, setNote] = useState('Called 12/15, ask for owner after 3pm');
  const [empty, setEmpty] = useState('');
  const [tab, setTab] = useState('Showcase');
  return (
    <div className="ios ios-page" style={{ minHeight: '100vh' }}>
      {/* Full-page screenshots: keep the bar in flow, as review-mobile-full.html does. */}
      {new URLSearchParams(location.search).has('flow') ? <style>{'.ios-bar{position:static}.ios-bar-spacer{display:none}'}</style> : null}
      <IosNavBar title="Review" back={{ label: 'Calls', onClick: noop }} actions={[{ label: 'Close', onClick: noop }]} />
      <IosTopBar title="Review mode" subtitle="1 of 39 · Approvals" tools={[{ label: 'Undo', icon: 'undo', onClick: noop }, { label: 'Close', onClick: noop }]} />
      <div className="ios-wrap">
        <div className="ios-col-l">
          <LeadHeader eyebrow="Landscaping, irrigation and snow · Chandler, AZ" title="House of Yards"
            meta={<><Pill>Quick win</Pill><span className="ios-found">Maricopa County · Found Dec 14</span></>} position="1 of 39" />
          <PhoneBlock label="Business phone · Owner unknown" phone="(480) 818-4516" tel="+14808184516" website="arizona.houseofyards.com" websiteHref="https://arizona.houseofyards.com" />
          <NotesField id="n1" value={note} onChange={setNote} status="Saved" />
          <WhyCall>Their website gives visitors a phone number, but no way to book, text, or request a quote.</WhyCall>
          <InfoList rows={[{ label: 'Owner', value: 'Owner unknown' }, { label: 'Website', value: 'arizona.houseofyards.com', href: 'https://arizona.houseofyards.com' }]} />
          <InsetSection title="Website">
            <InsetList>
              <InsetRow title="arizona.houseofyards.com" subtitle="Checked Dec 14 · Loaded (200)" href="https://arizona.houseofyards.com" />
              <InsetRow title="Page title" value="House of Yards | Landscaping" />
              <InsetRow title="Screenshot" value="Not captured" />
            </InsetList>
          </InsetSection>
          <InsetSection title="Previous interactions">
            <InsetList><InsetRow title="Previous interactions" value="0" chevron onClick={noop} expanded={false} /></InsetList>
          </InsetSection>
        </div>
        <div className="ios-col-r">
          <InsetSection title="Problems found" count={5}>
            <InsetList icons fixed>
              <InsetRow icon="cal" tone="red" title="No online booking" subtitle="No form or booking link on the site" source="https://arizona.houseofyards.com" />
              <InsetRow icon="tap" tone="red" title="No tap-to-call" subtitle="Phone number isn’t a call link on mobile" />
              <InsetRow icon="clock" tone="org" title="No hours shown" subtitle="Visitors can’t see when they’re open" />
              <InsetRow icon="share" tone="org" title="No social links" subtitle="No profiles linked from the site" />
              <InsetRow icon="pin" tone="org" title="No service area listed" subtitle="No list of towns they serve" source="https://arizona.houseofyards.com" />
            </InsetList>
          </InsetSection>
          <InsetSection title="What’s working" count={4}>
            <WorkingList items={[
              { label: 'Site loads', icon: 'globe', value: 'Yes' }, { label: 'Mobile layout', icon: 'mobile', value: 'Yes' },
              { label: 'HTTPS', icon: 'lock', value: 'Yes' }, { label: '4.6 ★ · 129 reviews', icon: 'star', value: 'Google Maps' },
            ]} />
          </InsetSection>
          <InsetSection title="Social media" footnote="Check the name, town and phone on a profile before you mention it.">
            <InsetList>
              <InsetRow title="Facebook" value="Search" valueHref="https://www.facebook.com/search/top?q=House%20of%20Yards" />
              <InsetRow title="Instagram" value="Search" valueHref="https://www.instagram.com/" />
            </InsetList>
          </InsetSection>
          <InsetSection title="Components">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '0 16px' }}>
              <Pill>Quick win</Pill><Pill dark>Selected</Pill>
              {['Showcase', 'Roadmap', 'Pitch'].map((t) => <ToolbarButton key={t} label={t} role="tab" selected={tab === t} onClick={() => setTab(t)} />)}
              <ToolbarButton label="Copy phone" icon="copy" onClick={noop} />
            </div>
          </InsetSection>
          <NotesField id="n2" value={empty} onChange={setEmpty} status="" />
          <PhoneBlock label="Business phone" phone={null} tel={null} />
          <FieldGroup>
            <FieldRow label="Username" htmlFor="u"><input id="u" autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="Username or email" /></FieldRow>
            <FieldRow label="Password" htmlFor="p"><input id="p" type="password" autoComplete="current-password" placeholder="Required" /></FieldRow>
          </FieldGroup>
          <button type="button" className="ios-go">Continue</button>
        </div>
      </div>
      <IosBarSpacer />
      <BottomActionBar hintLeft="← Reject, then pick a reason · U undo · Esc close" hintRight="→ Approve">
        <IosButton kind="secondary" icon="x" onClick={noop}>Reject</IosButton>
        <IosButton kind="primary" icon="check" onClick={noop}>Approve</IosButton>
      </BottomActionBar>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Gallery /></StrictMode>);
