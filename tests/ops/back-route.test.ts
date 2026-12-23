import { describe, expect, it } from 'vitest';
import { backAction, historyDepth, parentRoute } from '../../ops-app/src/ui/back-route';

// Issue #81: the parent-route fallback of the ops app's Back control and the
// history-vs-fallback decision. Pure units.

describe('parentRoute (#81)', () => {
  it('has no parent for top-level menu destinations or routes outside /app', () => {
    for (const p of ['/app/overview', '/app/home', '/app/outreach', '/app/outreach/', '/app/projects', '/app/studio', '/app/team', '/app/billing', '/login', '/', '/portal/x']) expect(parentRoute(p), p).toBeNull();
  });
  it('maps nested routes to their logical parent', () => {
    const cases: Array<[string, string]> = [
      ['/app/outreach/find', '/app/outreach'],
      ['/app/outreach/pool', '/app/outreach/find'],
      ['/app/outreach/calls', '/app/outreach'],
      ['/app/outreach/approvals', '/app/outreach'],
      ['/app/outreach/channel/google', '/app/outreach'],
      ['/app/outreach/call/3f0c', '/app/outreach/calls'],
      ['/app/outreach/call/lead/3f0c', '/app/outreach/calls'],
      ['/app/outreach/client/3f0c', '/app/outreach/companies'],
      ['/app/outreach/leads', '/app/outreach'],
      ['/app/overview/inbox', '/app/overview'],
      ['/app/overview/calendar', '/app/overview'],
      ['/app/home/calendar', '/app/overview'],
      ['/app/projects/3f0c', '/app/projects'],
      ['/app/studio/project/3f0c', '/app/studio'],
      ['/app/studio/project/3f0c/growth', '/app/studio/project/3f0c'],
      ['/app/studio/takeover/3f0c', '/app/studio'],
      ['/app/studio/marketing', '/app/studio'],
      ['/app/scaling-map/project/3f0c', '/app/scaling-map'],
      ['/app/scaling-map/project/3f0c/plan', '/app/scaling-map/project/3f0c'],
      ['/app/scaling-map/client/3f0c', '/app/scaling-map'],
      ['/app/team/person/3f0c', '/app/team'],
      ['/app/team/integrations', '/app/team'],
      ['/app/taskdesk/WF-1', '/app/taskdesk'],
      ['/app/onboarding/3f0c', '/app/onboarding'],
      ['/app/billing/expenses', '/app/billing'],
    ];
    for (const [from, to] of cases) expect(parentRoute(from), from).toBe(to);
  });
  it('ignores query, hash and trailing slashes', () => {
    expect(parentRoute('/app/outreach/find?mode=radius#map')).toBe('/app/outreach');
    expect(parentRoute('/app/projects/3f0c/')).toBe('/app/projects');
  });
});

describe('history vs fallback (#81)', () => {
  it('reads the in-app depth navigate() stores, treating anything else as none', () => {
    expect(historyDepth({ mbmDepth: 3 })).toBe(3);
    for (const s of [null, undefined, {}, { mbmDepth: 0 }, { mbmDepth: -1 }, { mbmDepth: '2' }, { mbmDepth: Number.NaN }, 'x']) expect(historyDepth(s)).toBe(0);
  });
  it('steps back through in-app history when there is some', () => {
    expect(backAction('/app/outreach/pool', { mbmDepth: 1 })).toEqual({ kind: 'history' });
  });
  it('goes to the parent on a deep link or fresh Home Screen launch', () => {
    expect(backAction('/app/outreach/pool', null)).toEqual({ kind: 'route', to: '/app/outreach/find' });
    expect(backAction('/app/outreach/client/3f0c', { mbmDepth: 0 })).toEqual({ kind: 'route', to: '/app/outreach/companies' });
  });
  it('offers nothing on top-level pages', () => {
    expect(backAction('/app/outreach', { mbmDepth: 4 })).toBeNull();
  });
});
