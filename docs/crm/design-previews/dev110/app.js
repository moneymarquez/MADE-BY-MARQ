// DEV-110 preview behaviour. Static sample content only; nothing is sent,
// stored or fetched. Icons are simple line drawings made for this preview.
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const P = {
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    sidebar: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M9.5 4.5v15"/>',
    overview: '<rect x="4" y="4" width="7" height="8" rx="2"/><rect x="13" y="4" width="7" height="5" rx="2"/><rect x="4" y="14" width="7" height="6" rx="2"/><rect x="13" y="11" width="7" height="9" rx="2"/>',
    map: '<path d="M9 5L4 7v12l5-2 6 2 5-2V5l-5 2z"/><path d="M9 5v12M15 7v12"/>',
    outreach: '<path d="M4 12h10M10 6l6 6-6 6"/><path d="M20 5v14"/>',
    proposals: '<path d="M7 3.5h7l4 4v13H7z"/><path d="M14 3.5v4h4M10 12h5M10 16h5"/>',
    onboarding: '<circle cx="12" cy="12" r="8"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>',
    projects: '<rect x="3.5" y="7" width="17" height="12" rx="2.5"/><path d="M9 7V5h6v2"/>',
    catalog: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><path d="M13 16.5h7M16.5 13v7"/>',
    agents: '<rect x="5" y="8" width="14" height="11" rx="3.5"/><path d="M12 4.5V8M9.5 13h.01M14.5 13h.01"/>',
    modules: '<path d="M12 3.5l7.5 4.25v8.5L12 20.5l-7.5-4.25v-8.5z"/><path d="M12 12l7.5-4.25M12 12v8.5M12 12L4.5 7.75"/>',
    team: '<circle cx="9" cy="8.5" r="3"/><path d="M3.5 19.5c0-3 2.5-5 5.5-5s5.5 2 5.5 5"/><path d="M16 5.6a3 3 0 0 1 0 5.8M20.5 19.5c0-2-1-3.7-2.8-4.5"/>',
    analytics: '<path d="M4 20V11M10 20V5M16 20v-6M3 20h18"/>',
    billing: '<rect x="3.5" y="6" width="17" height="13" rx="2.5"/><path d="M3.5 10h17M7 15h4"/>',
    guides: '<path d="M4.5 5.5c3-1 5.5-.5 7.5 1v13c-2-1.5-4.5-2-7.5-1z"/><path d="M19.5 5.5c-3-1-5.5-.5-7.5 1v13c2-1.5 4.5-2 7.5-1z"/>',
    approvals: '<path d="M12 3.5l7 3v5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9v-5z"/><path d="M9 12l2 2 4-4"/>',
    chev: '<path d="M9 5l7 7-7 7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    x: '<path d="M7 7l10 10M17 7L7 17"/>',
    alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>',
    more: '<circle cx="6" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="18" cy="12" r="1.4"/>',
    arrow: '<path d="M5 12h13M13 7l5 5-5 5"/>',
  };
  const svg = (k, cls = 'i') => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${P[k] || ''}</svg>`;
  const paintIcons = (root = document) => $$('[data-icon]', root).forEach((el) => { if (!el.firstChild) el.innerHTML = svg(el.dataset.icon); });

  // ---------- Navigation (plan 12 §12) ----------
  const NAV = [
    ['Today', [['overview', 'Overview', 'overview'], ['map', 'Scaling Map', 'map']]],
    ['Sales', [['outreach', 'Outreach', null, 6], ['proposals', 'Proposals', null, 2]]],
    ['Delivery', [['onboarding', 'Onboarding', 'empty', 2], ['projects', 'Projects', 'projects'], ['catalog', 'Service Catalog', 'catalog']]],
    ['Automation', [['agents', 'Agents', 'agents'], ['modules', 'Automation Modules', null]]],
    ['Business', [['team', 'Team', null], ['analytics', 'Analytics', null], ['billing', 'Billing', null]]],
    ['Help', [['guides', 'Guides', 'components']]],
  ];
  const navHtml = (prefix) => NAV.map(([g, items], gi) => `<div class="navg"><h2 id="${prefix}-g${gi}">${g}</h2><ul class="nav" aria-labelledby="${prefix}-g${gi}">${items.map(([k, t, view, n]) =>
    `<li><a href="${view ? '#' + view : '#'}" data-nav="${k}"${view ? '' : ` data-toast="${t} is not part of this preview."`}${n ? ` aria-label="${t}, ${n} need attention"` : ''}>${svg(k)}<span class="t">${t}</span>${n ? `<span class="badge" aria-hidden="true">${n}</span>` : ''}</a></li>`).join('')}</ul></div>`).join('');
  $$('[data-navhost]').forEach((h, i) => { h.innerHTML = navHtml(i ? 'dn' : 'sn'); });
  $('#bbar').innerHTML = [['overview', 'Overview', 'overview'], ['map', 'Map', 'map'], ['outreach', 'Outreach', null], ['projects', 'Projects', 'projects'], ['more', 'More', null]]
    .map(([k, t, v]) => `<a href="${v ? '#' + v : '#'}" data-nav="${k}"${v ? '' : ` data-toast="${t} is not part of this preview."`}>${svg(k)}<span>${t}</span></a>`).join('');
  $('#menu').innerHTML = svg('menu');
  $('#drawer-close').innerHTML = svg('close');
  $('#collapse').innerHTML = svg('sidebar');
  $('[data-close]').innerHTML = svg('close');
  paintIcons();

  // ---------- Views ----------
  const VIEWS = {
    overview: ['Overview', 'overview'], components: ['Guides', 'guides'], empty: ['Onboarding', 'onboarding'], projects: ['Projects', 'projects'],
    map: ['Scaling Map', 'map'], 'client-map': ['Scaling Map', 'map'], catalog: ['Service Catalog', 'catalog'], agents: ['Agents', 'agents'], diagnostic: ['Riverbend Provisions', 'projects'],
  };
  let current = 'overview';
  const show = (view, focusTitle) => {
    if (!VIEWS[view]) view = 'overview';
    current = view;
    $$('[data-view]').forEach((s) => { s.hidden = s.dataset.view !== view; });
    const [title, nav] = VIEWS[view];
    $('#hdr-title').textContent = title;
    $$('[data-nav]').forEach((a) => { if (a.dataset.nav === nav) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    const pvSel = $('#pv-view');
    if (pvSel.value !== 'explain' || view !== 'map') pvSel.value = view;
    if (view === 'client-map') requestAnimationFrame(drawEdges);
    if (focusTitle) { const h = $(`[data-view="${view}"] h1`); h.tabIndex = -1; h.focus(); }
    window.scrollTo(0, 0);
  };
  window.addEventListener('hashchange', () => show(location.hash.slice(1), true));

  // ---------- Modal layer: drawer, sheet ----------
  const stack = [];
  const focusables = (el) => $$('a[href], button:not([disabled]), select, input, [tabindex]:not([tabindex="-1"])', el).filter((x) => !x.closest('[hidden]') && x.offsetParent !== null);
  const setInert = () => {
    const top = stack[stack.length - 1];
    ['#app', '.pv', '#drawer', '#sheet'].forEach((s) => { const el = $(s); el.inert = !!top && el !== top.el; });
    const scrim = $('#scrim');
    scrim.hidden = !top;
    scrim.classList.toggle('on', !!top);
    document.body.style.overflow = top ? 'hidden' : '';
  };
  const openLayer = (el, opener, focusEl) => {
    el.hidden = false;
    stack.push({ el, opener });
    setInert();
    void el.offsetWidth;
    el.classList.add('on');
    (focusEl || focusables(el)[0])?.focus();
  };
  const closeLayer = (restore = true) => {
    const top = stack.pop();
    if (!top) return;
    top.el.classList.remove('on');
    top.el.hidden = true;
    setInert();
    if (restore && top.opener && top.opener.isConnected && top.opener.offsetParent !== null) top.opener.focus();
    if (top.el.id === 'drawer') $('#menu').setAttribute('aria-expanded', 'false');
  };
  const openDrawer = () => {
    $('#menu').setAttribute('aria-expanded', 'true');
    const first = $('#drawer .nav a');
    openLayer($('#drawer'), $('#menu'), first);
  };
  $('#menu').addEventListener('click', openDrawer);
  $('#drawer-close').addEventListener('click', () => closeLayer());
  $('#scrim').addEventListener('click', () => closeLayer());
  document.addEventListener('keydown', (e) => {
    const top = stack[stack.length - 1];
    if (!top) return;
    if (e.key === 'Escape') { e.preventDefault(); closeLayer(); return; }
    if (e.key === 'Tab') {
      const f = focusables(top.el);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });
  // Drawer links: close, then move focus to the new page title.
  $('#drawer').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-nav]');
    if (!a || a.dataset.toast) return;
    closeLayer(false);
  });

  // ---------- Toast ----------
  let toastTimer;
  const toast = (msg, undo) => {
    const t = $('#toast');
    t.innerHTML = `${svg('check')}<span>${esc(msg)}</span>${undo ? '<button type="button">Undo</button>' : ''}`;
    t.classList.add('on');
    clearTimeout(toastTimer);
    if (!new URLSearchParams(location.search).has('open')) toastTimer = setTimeout(() => t.classList.remove('on'), 4000);
    const b = $('button', t);
    if (b) b.addEventListener('click', () => { t.classList.remove('on'); });
  };

  // ---------- Sheets ----------
  const sheet = $('#sheet');
  const SHEETS = {};
  const openSheet = (kind, opener, opts = {}) => {
    const def = SHEETS[kind];
    if (!def) return;
    const d = def(opts);
    sheet.classList.toggle('confirm', !!d.confirm);
    $('#sheet-title').textContent = d.title;
    $('#sheet-body').innerHTML = d.body;
    $('#sheet-foot').innerHTML = d.foot || '';
    $('#sheet-foot').hidden = !d.foot;
    $('.sh', sheet).hidden = !!d.confirm;
    if (d.confirm) sheet.setAttribute('aria-labelledby', 'confirm-title'); else sheet.setAttribute('aria-labelledby', 'sheet-title');
    paintIcons(sheet);
    d.wire?.(sheet);
    openLayer(sheet, opener, d.focus ? $(d.focus, sheet) : $('[data-close]', sheet));
  };
  sheet.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { closeLayer(); return; }
    const t = e.target.closest('[data-sheet-toast]');
    if (t && t.getAttribute('aria-disabled') !== 'true') { closeLayer(); toast(t.dataset.sheetToast, t.dataset.undo); }
  });

  SHEETS.sheet = () => ({
    title: 'Approve proposal v2',
    body: `<div class="notice">${svg('info')}<span>Bottom sheet on phone; side sheet from 700px. Drag handle is decorative; Close and Escape both work.</span></div>
      <ul class="group">
        <li><div class="rowi"><span class="grow"><span class="t">Client</span></span><span class="v">Riverbend Provisions</span></div></li>
        <li><div class="rowi"><span class="grow"><span class="t">Option</span></span><span class="v">Growth · 3 services</span></div></li>
        <li><div class="rowi"><span class="grow"><span class="t">Price</span></span><span class="chip est">Estimate, not approved</span></div></li>
        <li><div class="rowi"><span class="grow"><span class="t">Prepared by</span></span><span class="v">Sam Lee</span></div></li>
      </ul>
      <p class="small muted">Approving lets the proposal be sent. Nothing is sent from this preview.</p>`,
    foot: `<button type="button" class="btn secondary" data-close>Not now</button><button type="button" class="btn" data-sheet-toast="Proposal approved (preview only)." data-undo="1">Approve</button>`,
  });
  SHEETS.confirm = () => ({
    confirm: true,
    title: 'Pause module?',
    body: `<span class="warnic">${svg('alert')}</span><h2 id="confirm-title" style="font:600 22px/1.2 var(--font-display)">Pause Instant lead follow-up?</h2>
      <p class="muted" style="max-width:34ch">Riverbend Provisions stops getting automatic replies right away. New leads wait for a person.</p>`,
    foot: `<button type="button" class="btn danger" data-sheet-toast="Module paused (preview only)." data-undo="1">Pause module</button><button type="button" class="btn secondary" data-close>Cancel</button>`,
    focus: '.btn.secondary',
  });

  // New Project (plan 12 §8)
  const CLIENTS = [
    ['Riverbend Provisions', true, true, ''],
    ['Harborlight Dental', true, false, 'Onboarding checklist 3 of 7'],
    ['Copperline Bikes', false, false, 'Proposal sent, not accepted'],
  ];
  const req = (ok, label) => `<span class="chip ${ok ? 'ok' : 'err'}">${label}: ${ok ? 'met' : 'not met'}</span>`;
  SHEETS.newproject = ({ path = 'client' }) => ({
    title: 'New project',
    body: `<div class="segc full" role="group" aria-label="How to start">
        <button type="button" data-np="client" aria-pressed="${path === 'client'}">From a client</button>
        <button type="button" data-np="template" aria-pressed="${path === 'template'}">From a template</button>
        <button type="button" data-np="practice" aria-pressed="${path === 'practice'}">Practice</button>
      </div>
      <div data-npp="client"${path === 'client' ? '' : ' hidden'} class="stack">
        <p class="small muted">Pick a client. Create works only when both prerequisites are met.</p>
        <fieldset style="border:0;margin:0;padding:0"><legend class="sr">Client</legend>
        <ul class="group">${CLIENTS.map(([n, a, o, why], i) => `<li><label class="pick"><input type="radio" name="npc" value="${i}"${i === 0 ? ' checked' : ''}><span class="top"><span class="dot" aria-hidden="true"></span>${n}</span>
          <span class="prq">${req(a, 'Accepted proposal')}${req(o, 'Onboarding complete')}</span>${why ? `<span class="small muted" style="padding-left:32px">${why}</span>` : ''}</label></li>`).join('')}</ul></fieldset>
      </div>
      <div data-npp="template"${path === 'template' ? '' : ' hidden'} class="stack">
        <label class="field">Template<select style="min-height:44px;border:1px solid var(--line);border-radius:10px;padding:0 12px;background:var(--surface);font-weight:400"><option>Local SEO launch · SEO-02 v3</option><option>Website rebuild · WEB-01 v2</option></select></label>
        <div class="notice">${svg('info')}<span>Applies only to a client that passed proposal, payment and onboarding.</span></div>
        <p class="sect" style="margin:0 0 0 4px">Preview · 3 milestones, 9 tasks</p>
        <ul class="group">
          <li><div class="rowi"><span class="grow"><span class="t">1. Audit and access</span><br><span class="d">Profile access · citation audit · keyword baseline</span></span></div></li>
          <li><div class="rowi"><span class="grow"><span class="t">2. Fix and publish</span><br><span class="d">Depends on 1 · profile fixes · location pages · schema</span></span></div></li>
          <li><div class="rowi"><span class="grow"><span class="t">3. Review and report</span><br><span class="d">Depends on 2 · owner review · first report · handover</span></span></div></li>
        </ul>
      </div>
      <div data-npp="practice"${path === 'practice' ? '' : ' hidden'} class="stack">
        <div class="notice practice">${svg('alert')}<span>Practice — nothing is sent, charged, signed or spent.</span></div>
        <label class="field">Project name<input type="text" value="Practice — Sam’s walkthrough"></label>
        <p class="small muted">Created under your practice client. It skips proposal and payment only because it is practice, and it stays out of analytics and the Scaling Map.</p>
      </div>`,
    foot: `<button type="button" class="btn secondary" data-close>Cancel</button><button type="button" class="btn" id="np-go">Create project</button>`,
    focus: `[data-np="${path}"]`,
    wire: (el) => {
      const go = $('#np-go', el);
      const sync = () => {
        const p = $('[data-np][aria-pressed="true"]', el).dataset.np;
        $$('[data-npp]', el).forEach((x) => { x.hidden = x.dataset.npp !== p; });
        let ok = true, label = 'Create project', msg = 'Project created (preview only).';
        if (p === 'client') {
          const c = CLIENTS[+$('input[name="npc"]:checked', el).value];
          ok = c[1] && c[2];
          if (!ok) label = 'Create project (prerequisites not met)';
        } else if (p === 'template') { label = 'Choose a client to apply'; msg = 'Template kept. Apply it from an eligible client (preview only).'; }
        else { label = 'Create practice project'; msg = 'Practice project created (preview only).'; }
        go.textContent = label;
        go.setAttribute('aria-disabled', String(!ok));
        go.dataset.sheetToast = msg;
      };
      el.addEventListener('change', sync);
      $$('[data-np]', el).forEach((b) => b.addEventListener('click', () => { $$('[data-np]', el).forEach((x) => x.setAttribute('aria-pressed', String(x === b))); sync(); }));
      sync();
    },
  });

  // Explain (plan 12 §6): eight answers; answer 3 live with its source.
  SHEETS.explain = () => ({
    title: 'Explain: Proposal stage',
    body: `<div class="row"><span class="chip gold">Draft guide, not reviewed</span><span class="small muted">Guide explain.proposal v1</span></div>
      <div class="ans"><h3><span class="q" aria-hidden="true">1</span>What is this?</h3><p>The step where a client has a written offer with options and prices, waiting for them to accept.</p></div>
      <div class="ans"><h3><span class="q" aria-hidden="true">2</span>Why it matters</h3><p>Nothing is built or charged until a proposal is accepted. Deals that sit here go cold.</p></div>
      <div class="ans live"><h3><span class="q" aria-hidden="true">3</span>What’s happening now <span class="chip ok">Live</span></h3><p>3 engagements are at Proposal. 2 are blocked: the price for WEB-01 v2 is not approved. Oldest: Harborlight Dental, 6 days.</p><p class="src">Source: engagements (open, stage proposal) and the proposal blocker in lifecycle.ts · read 09:12</p></div>
      <div class="ans"><h3><span class="q" aria-hidden="true">4</span>What data is used</h3><p>Open engagements, their proposal versions, catalog prices and approval records. Practice clients are left out.</p></div>
      <div class="ans"><h3><span class="q" aria-hidden="true">5</span>How the automation works</h3><p>The Orchestrator can draft a proposal from an approved diagnostic. It never sends one: sending always needs your approval.</p></div>
      <div class="ans"><h3><span class="q" aria-hidden="true">6</span>How to do it by hand</h3><p>Open the client, choose Proposals, build the options from the catalog, then submit for approval.</p></div>
      <div class="ans"><h3><span class="q" aria-hidden="true">7</span>What could go wrong</h3><p>An unapproved price blocks sending. A proposal built without an approved diagnostic shows a warning you can override with a reason.</p></div>
      <div class="ans"><h3><span class="q" aria-hidden="true">8</span>How to verify</h3><p>The proposal shows “Approved” with your name and time, and the client record’s timeline lists the send.</p></div>`,
  });

  // Service Catalog (plan 12 §3). Sample rows; every price is an unapproved estimate.
  const CAT = [
    ['WEB-01', 'Website rebuild', 'Web and e-commerce', 'Foundation', 'Intermediate', 'Approved', '$4,500–$9,000 flat', 3],
    ['SEO-02', 'Local SEO launch', 'SEO', 'Visibility', 'Basic', 'Approved', '$1,200–$2,400 per location', 3],
    ['BRD-01', 'Brand starter kit', 'Branding and design', 'Foundation', 'Basic', 'Draft', '$900–$1,800 flat', 1],
    ['CRM-03', 'Lead follow-up setup', 'CRM and sales automation', 'Conversion', 'Intermediate', 'Approved', '$1,500–$3,000 flat', 2],
    ['ADS-01', 'Paid search pilot', 'Paid acquisition', 'Acquisition', 'Advanced', 'Draft', '12–15% of ad spend', 1],
    ['MSG-02', 'Review and referral flow', 'Messaging and retention', 'Retention', 'Intermediate', 'Draft', '$300–$600 per month', 1],
    ['ANL-01', 'Monthly growth report', 'Analytics and reporting', 'Scale', 'Basic', 'Approved', '$250–$500 per month', 2],
  ];
  const uniq = (i) => [...new Set(CAT.map((r) => r[i]))];
  uniq(2).forEach((f) => $('#f-family').insertAdjacentHTML('beforeend', `<option>${f}</option>`));
  uniq(3).forEach((f) => $('#f-phase').insertAdjacentHTML('beforeend', `<option>${f}</option>`));
  const renderCat = () => {
    const [fa, ph, cx, ap] = ['#f-family', '#f-phase', '#f-cx', '#f-ap'].map((s) => $(s).value);
    const rows = CAT.filter((r) => (!fa || r[2] === fa) && (!ph || r[3] === ph) && (!cx || r[4] === cx) && (!ap || r[5] === ap));
    $('#catlist').innerHTML = rows.length ? rows.map((r) => `<li><button type="button" class="rowi" data-cat="${r[0]}"><span class="grow"><span class="t">${r[1]}</span> <span class="d">${r[0]} v${r[7]}</span><br><span class="d">${r[2]} · ${r[3]} · ${r[4]}</span></span>
      <span class="stack" style="justify-items:end;gap:6px"><span class="chip ${r[5] === 'Approved' ? 'ok' : 'gold'}">${r[5]}</span><span class="chip est hide-m">Estimate, not approved</span></span>${svg('chev', 'chev')}</button></li>`).join('')
      : `<li><div class="empty"><h3>No services match</h3><p>Try a different family or phase.</p></div></li>`;
  };
  ['#f-family', '#f-phase', '#f-cx', '#f-ap'].forEach((s) => $(s).addEventListener('change', renderCat));
  renderCat();
  $('#catlist').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b) openSheet('catalog', b, { code: b.dataset.cat }); });
  SHEETS.catalog = ({ code = 'WEB-01' }) => {
    const r = CAT.find((x) => x[0] === code) || CAT[0];
    const vers = Array.from({ length: r[7] }, (_, i) => r[7] - i);
    return {
      title: r[1],
      body: `<div class="row"><span class="chip ${r[5] === 'Approved' ? 'ok' : 'gold'}">${r[5]}</span><span class="small muted">${r[0]} · ${r[2]}</span></div>
        <div class="card pad stack"><span class="small muted">Price range</span><span style="font:600 26px/1.1 var(--font-display)">${r[6]}</span><span class="chip est" style="justify-self:start">Estimate, not approved</span></div>
        <ul class="group">
          <li><div class="rowi"><span class="grow">Phase</span><span class="v">${r[3]}</span></div></li>
          <li><div class="rowi"><span class="grow">Complexity</span><span class="v">${r[4]}</span></div></li>
          <li><div class="rowi"><span class="grow">Human review</span><span class="v">Always</span></div></li>
          <li><div class="rowi"><span class="grow">Prerequisites</span><span class="v">${r[0] === 'SEO-02' ? 'WEB-01' : 'None'}</span></div></li>
          <li><div class="rowi"><span class="grow">Industries</span><span class="v">Universal</span></div></li>
        </ul>
        <p class="sect" style="margin:0 0 0 4px">Versions</p>
        <ul class="group">${vers.map((v, i) => `<li><div class="rowi"><span class="grow"><span class="t">Version ${v}</span><br><span class="d">${i === 0 ? (r[5] === 'Approved' ? 'Approved by Sam Lee, Nov 28' : 'Draft, edited Dec 8') : i === 1 ? 'Approved by Sam Lee, Sep 14' : 'Created Jun 2'}</span></span><span class="chip ${i === 0 ? (r[5] === 'Approved' ? 'ok' : 'gold') : ''}">${i === 0 ? r[5] : 'Retired'}</span></div></li>`).join('')}</ul>`,
      foot: `<button type="button" class="btn secondary" data-close>Close</button><button type="button" class="btn" data-sheet-toast="New draft version started (preview only).">New version</button>`,
    };
  };

  // ---------- Scaling Map, company (plan 12 §5) ----------
  const PH = [
    ['Attract', [['lead', 7], ['questionnaire', 4]]],
    ['Diagnose', [['meeting', 3], ['diagnostic approved', null]]],
    ['Commit', [['proposal', 3, 2], ['agreement', 2], ['payment', 1]]],
    ['Launch', [['onboarding', 2, 1], ['scaling_project', 1]]],
    ['Build', [['execution', 4], ['owner_approval', 2, 2], ['delivery', 1]]],
    ['Grow', [['ongoing_service', 5]]],
  ];
  const BN = [
    ['proposal', 2, 'Proposal needs an approved price before it can be sent', 'Harborlight Dental, 6 days'],
    ['owner_approval', 2, 'Deliverable is waiting for owner sign-off', 'Riverbend Provisions, 2 days'],
    ['onboarding', 1, 'Onboarding checklist incomplete (3 of 7)', 'Harborlight Dental, 4 days'],
  ];
  $('#map-phases').innerHTML = `<div class="phases">${PH.map(([p, st], i) => {
    const tot = st.reduce((a, s) => a + (s[1] || 0), 0);
    return `<section class="phase" aria-labelledby="ph${i}"><span class="pn">Phase ${i + 1}</span><h3 id="ph${i}">${p}<span class="small muted num">${tot}</span></h3>
      ${st.map(([n, c, b]) => c == null
        ? `<div class="stg milestone"><span><code>${n}</code><span class="flag" style="color:var(--ink-3)">Milestone, not a stage</span></span></div>`
        : `<div class="stg${b ? ' hot' : ''}"><span><code>${n}</code>${b ? `<span class="flag">${b} blocked</span>` : ''}</span><b>${c}</b></div>`).join('')}</section>`;
  }).join('')}</div>`;
  $('#map-list').innerHTML = `<div class="card tablewrap"><table class="tm"><caption>Open engagements by stage</caption><thead><tr><th scope="col">Phase</th><th scope="col">Stage</th><th scope="col" class="r">Open</th><th scope="col" class="r">Blocked</th><th scope="col">Oldest blocker</th></tr></thead><tbody>
    ${PH.flatMap(([p, st]) => st.filter((s) => s[1] != null).map(([n, c, b]) => { const bn = BN.find((x) => x[0] === n); return `<tr><td>${p}</td><td><b>${n}</b></td><td class="r num">${c}</td><td class="r num">${b || 0}</td><td class="full">${bn ? `${bn[2]} · ${bn[3]}` : '<span class="muted">None</span>'}</td></tr>`; })).join('')}</tbody></table></div>`;
  $('#bnecks').innerHTML = BN.map(([s, n, why, old]) => `<li><button type="button" class="rowi" data-open="explain"><span class="grow bneck" style="padding:0"><span class="t"><code>${s}</code> · ${n} blocked</span><q>${why}</q><span class="d">Oldest: ${old}</span></span><span class="help" aria-hidden="true">?</span></button></li>`).join('');
  $('#approvals').innerHTML = [['Proposals', 2], ['Deliverables', 2], ['Diagnostic', 1], ['Agent dispatch', 1]].map(([k, n]) => `<li><div class="rowi"><span class="grow t">${k}</span><span class="chip warn">${n} waiting</span></div></li>`).join('');
  $('#integrations').innerHTML = [['WhatsApp Business', 'Configured', 'warn'], ['Stripe', 'Tested, fixture mode', 'warn'], ['Google Business Profile', 'Planned', 'planned'], ['AI receptionist', 'Planned', 'planned']]
    .map(([k, s, c]) => `<li><div class="rowi"><span class="grow t">${k}</span><span class="chip ${c}">${s}</span></div></li>`).join('');
  const setMode = (m) => {
    $$('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
    $('#map-phases').hidden = m !== 'map';
    $('#map-list').hidden = m !== 'list';
  };
  $$('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

  // ---------- Scaling Map, client ----------
  $('#svc').innerHTML = [
    ['WEB-01 Website rebuild', 'Service · in approved plan', 'ok', 'In plan'],
    ['SEO-02 Local SEO launch', 'Service · in approved plan', 'ok', 'In plan'],
    ['Instant lead follow-up', 'Module · checklist done, test pending', 'warn', 'Configured'],
    ['AI receptionist', 'Module · recommended, not built', 'planned', 'Planned'],
    ['Review and referral flow', 'Service · not yet in a plan', 'planned', 'Planned'],
  ].map(([t, d, c, s]) => `<li${c === 'planned' ? ' class="is-planned" style="margin:6px;border-radius:10px"' : ''}><div class="rowi"><span class="grow"><span class="t">${t}</span><br><span class="d">${d}</span></span><span class="chip ${c}">${s}</span></div></li>`).join('');
  const gate = (ok, t, d) => `<li><div class="rowi gate"><span class="mark ${ok ? 'ok' : 'pending'}">${svg(ok ? 'check' : 'more')}</span><span class="grow"><span class="t">${t}</span><br><span class="d">${d}</span></span><span class="sr">${ok ? 'passed' : 'pending'}</span></div></li>`;
  $('#gates').innerHTML = [gate(1, 'Proposal accepted', 'Dec 1 · Growth option'), gate(1, 'Payment received', 'Dec 2 · deposit'), gate(1, 'Onboarding complete', 'Dec 4 · 7 of 7'), gate(1, 'Plan approved', 'Dec 5 · plan v1'), gate(0, 'Homepage approved', 'Pending · owner')].join('');
  $('#blockers').innerHTML = [['Launch and local SEO waits on Website build', 'Dependency · M3 after M2'], ['Google Business Profile access not granted', 'Client action · asked Dec 6']]
    .map(([t, d]) => `<li><div class="rowi"><span class="ic" style="background:var(--err-bg);color:var(--err)">${svg('alert')}</span><span class="grow"><span class="t">${t}</span><br><span class="d">${d}</span></span><span class="chip err">Blocked</span></div></li>`).join('');
  const MS = [
    ['m1', 'M1', 'Brand kit refresh', 'ok', 'Done', [], 1, 1, 'Design agent · Sam Lee'],
    ['m2', 'M2', 'Website build', 'warn', 'In progress', ['m1'], 2, 1, 'Design agent · 6 of 9 tasks'],
    ['m4', 'M4', 'Lead follow-up setup', 'warn', 'Testing', ['m1'], 2, 2, 'Sam Lee · module configured'],
    ['m3', 'M3', 'Launch and local SEO', 'err', 'Blocked', ['m2'], 3, 1, 'Waits on M2 and profile access'],
    ['m5', 'M5', 'Review and referral flow', 'planned', 'Planned', ['m3', 'm4'], 3, 2, 'Not in the approved plan yet'],
  ];
  const name = (id) => MS.find((m) => m[0] === id);
  $('#dag').innerHTML = `<svg class="edges" aria-hidden="true"><defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#625c50"/></marker></defs></svg>` +
    MS.map(([id, k, t, c, s, dep, col, row, who]) => `<article class="ms${c === 'err' ? ' blocked' : ''}${c === 'planned' ? ' is-planned' : ''}" id="${id}" style="--c:${col};--r:${row}" aria-label="${k} ${t}, ${s}">
      <span class="k">${k}</span><h4>${t}</h4><span class="chip ${c}" style="justify-self:start">${s}</span><span class="d small muted">${who}</span>
      <span class="dep">${dep.length ? `${svg('arrow')}Depends on ${dep.map((d) => `${name(d)[1]} ${name(d)[2]}`).join(' and ')}` : 'No dependencies'}</span></article>`).join('');
  function drawEdges() {
    const dag = $('#dag');
    if (!dag || dag.offsetParent === null) return;
    const box = dag.getBoundingClientRect();
    const g = $('svg.edges', dag);
    $$('path.e', g).forEach((p) => p.remove());
    const stacked = getComputedStyle(dag).gridTemplateColumns.split(' ').length === 1;
    for (const [id, , , , , dep] of MS) for (const d of dep) {
      const a = $('#' + d).getBoundingClientRect(), b = $('#' + id).getBoundingClientRect();
      let path;
      if (stacked) {
        const xa = a.left - box.left, xb = b.left - box.left, y1 = a.top - box.top + 22, y2 = b.top - box.top + 22;
        const x = 4 + (MS.findIndex((m) => m[0] === d) % 3) * 5;
        path = `M${xa} ${y1} H${x} V${y2} H${xb - 2}`;
      } else if (Math.abs(a.left - b.left) < 10) {
        const x = a.left - box.left + a.width / 2;
        path = `M${x} ${a.bottom - box.top} V${b.top - box.top - 2}`;
      } else {
        const x1 = a.right - box.left, y1 = a.top - box.top + a.height / 2, x2 = b.left - box.left - 2, y2 = b.top - box.top + b.height / 2, mx = (x1 + x2) / 2;
        path = `M${x1} ${y1} C${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
      }
      g.insertAdjacentHTML('beforeend', `<path class="e" d="${path}" fill="none" stroke="#625c50" stroke-width="1.6" ${name(id)[3] === 'planned' ? 'stroke-dasharray="5 4"' : ''} marker-end="url(#ah)"/>`);
    }
  }
  window.addEventListener('resize', drawEdges);

  // ---------- Agents (plan 12 §9) ----------
  const AG = [
    ['Orchestrator', 'AI agent', 2, 'Review', ''],
    ['Design', 'AI agent', 2, 'Review', ''],
    ['Marketing', 'AI agent', 2, 'Review', 'Made by Marq only'],
    ['SEO', 'AI agent', 2, 'Review', 'Rules and rubric'],
    ['Sales', 'AI agent', 0, 'Planned', 'New role'],
    ['Customer Support', 'AI agent', 0, 'Planned', 'New role'],
    ['Operations', 'AI agent', 0, 'Planned', 'New role'],
    ['Analytics', 'AI agent', 0, 'Planned', 'New role'],
    ['Assistant', 'AI agent', 1, 'Deferred', 'Imported, on hold'],
    ['Backend', 'Builder (Claude Code), not an in-app agent', null, 'Builder', 'Writes software through reviewed pull requests'],
  ];
  $('#roster').innerHTML = AG.map(([n, kind, step, st, note]) => {
    const planned = st === 'Planned';
    const chip = planned ? 'planned' : st === 'Builder' ? 'gold' : st === 'Deferred' ? '' : 'warn';
    const life = step == null ? '<span class="d">No training lifecycle: not an in-app agent</span>'
      : `<span class="d">${step ? `Lifecycle step ${step} of 10 · ${['', 'Import', 'Review'][step]}` : 'Not imported yet'}</span><span class="lc" aria-hidden="true">${Array.from({ length: 10 }, (_, i) => `<i class="${i < step ? 'on' : ''}"></i>`).join('')}</span>`;
    return `<li${planned ? ' class="is-planned" style="margin:6px;border-radius:10px"' : ''}><div class="rowi"><span class="avatar${n === 'Backend' ? ' gold' : ''}" aria-hidden="true">${n.split(' ').map((w) => w[0]).join('')}</span><span class="grow"><span class="t">${n}</span> <span class="d">· ${kind}</span><br>${note ? `<span class="d">${note}</span><br>` : ''}${life}</span><span class="chip ${chip}">${st}</span></div></li>`;
  }).join('');

  // ---------- Diagnostic findings (plan 12 §1) ----------
  const FK = [
    ['Strengths', [['Loyal repeat customers; 41% of orders are repeat', 'retention', 'verified', 'POS export, Nov'], ['Strong product photos already shot', 'branding', 'verified', 'Shared drive review']]],
    ['Problems', [['Website checkout drops on mobile', 'web_presence', 'verified', 'Analytics, last 90 days'], ['Phone goes unanswered on weekends', 'sales_conversion', 'assumption', 'Owner interview']]],
    ['Opportunities', [['Catering orders from nearby offices', 'market_demand', 'research', 'Area business listings'], ['Review requests after pickup could lift ratings', 'reputation', 'hypothesis', 'Pattern in similar shops']]],
    ['Blockers', [['No admin access to Google Business Profile', 'search', 'verified', 'Access request, Dec 6']]],
    ['Unknowns', [['Margin by product line', 'pricing_profitability', 'assumption', 'Not provided yet']]],
    ['Specialist needed', [['Food labelling rules for online sales', 'industry_specific', 'research', 'State guidance, unreviewed']]],
  ];
  $('#findings').innerHTML = FK.map(([k, fs]) => `<div class="fgroup"><h3>${k} <span class="n">${fs.length}</span></h3><ul class="group">${fs.map(([t, dim, ev, src]) =>
    `<li><div class="rowd finding"><span class="t" style="font-weight:560">${t}</span><span class="meta"><span class="chip ev-${ev}">${ev[0].toUpperCase() + ev.slice(1)}</span><span>${dim}</span><span aria-hidden="true">·</span><span>${src}</span></span></div></li>`).join('')}</ul></div>`).join('');

  // ---------- Components: loading ----------
  const loaded = `<ul class="group">${[['Riverbend Provisions', 'Execution', 'ok', 'On track'], ['Harborlight Dental', 'Onboarding', 'warn', 'Needs files'], ['Northgate Fitness', 'Proposal', 'err', 'Overdue']]
    .map(([t, s, c, l]) => `<li><div class="rowi"><span class="grow"><span class="t">${t}</span><br><span class="d">${s}</span></span><span class="chip ${c}">${l}</span></div></li>`).join('')}</ul>`;
  const skel = `<ul class="group" aria-busy="true"><li class="sr">Loading clients</li>${[0, 1, 2].map(() => `<li><div class="rowi" aria-hidden="true"><span class="grow"><span class="sk" style="width:55%;height:14px"></span><span class="sk" style="width:30%;height:11px;margin-top:8px"></span></span><span class="sk" style="width:72px;height:22px;border-radius:999px"></span></div></li>`).join('')}</ul>`;
  const setLoading = (on) => { $('#loadbox').innerHTML = on ? skel : loaded; const b = $('#toggle-loading'); b.setAttribute('aria-pressed', String(on)); b.textContent = on ? 'Show loaded' : 'Show loading'; };
  $('#toggle-loading').addEventListener('click', () => setLoading($('#toggle-loading').getAttribute('aria-pressed') !== 'true'));

  // ---------- Global clicks ----------
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-toast]');
    if (t) { e.preventDefault(); if (stack.length && t.closest('#drawer')) closeLayer(); toast(t.dataset.toast); return; }
    const o = e.target.closest('[data-open]');
    if (o && !o.closest('#sheet')) {
      const k = o.dataset.open;
      if (o.tagName === 'A') { e.preventDefault(); const v = o.getAttribute('href').slice(1); if (v !== current) { location.hash = v; } }
      if (k === 'toast') toast('Lead added (preview only).', true);
      else openSheet(k, o.tagName === 'A' ? $('#menu') : o);
    }
  });

  // ---------- Preview toolbar ----------
  const params = new URLSearchParams(location.search);
  const setNav = (v) => {
    document.documentElement.dataset.nav = v;
    $$('[data-navv]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.navv === v)));
    const u = new URL(location.href); u.searchParams.set('nav', v); history.replaceState(null, '', u);
    requestAnimationFrame(drawEdges);
  };
  $$('[data-navv]').forEach((b) => b.addEventListener('click', () => setNav(b.dataset.navv)));
  $('#pv-view').addEventListener('change', (e) => {
    const v = e.target.value;
    if (v === 'explain') { if (current !== 'map') location.hash = 'map'; setTimeout(() => openSheet('explain', e.target), 0); }
    else location.hash = v;
  });
  const setCollapsed = (c) => { document.documentElement.dataset.collapsed = c ? '1' : '0'; const b = $('#collapse'); b.setAttribute('aria-pressed', String(c)); b.setAttribute('aria-label', c ? 'Expand sidebar' : 'Collapse sidebar'); requestAnimationFrame(drawEdges); };
  $('#collapse').addEventListener('click', () => setCollapsed(document.documentElement.dataset.collapsed !== '1'));

  // ---------- Initial state from the URL ----------
  setNav(['drawer', 'pinned', 'bar'].includes(params.get('nav')) ? params.get('nav') : 'drawer');
  setCollapsed(params.get('collapsed') === '1');
  setMode(params.get('mode') === 'list' ? 'list' : 'map');
  setLoading(params.get('loading') === '1');
  show(location.hash.slice(1) || 'overview', false);
  const open = params.get('open');
  if (open === 'drawer') openDrawer();
  else if (open === 'toast') toast('Lead added (preview only).', true);
  else if (open === 'explain') { $('#pv-view').value = 'explain'; openSheet('explain', $('#menu')); }
  else if (open) openSheet(open, $('#menu'), { path: params.get('path') || 'client', code: params.get('code') || 'WEB-01' });
  window.__drawEdges = drawEdges;
})();
