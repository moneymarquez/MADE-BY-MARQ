import { View, useResource } from './lib';
import { SalesHome, Welcome } from './team';
import { TaskDeskHome } from './taskinbox';

// Staff Overview (master brief §13: "human role-specific workspace, not the
// owner dashboard"). A sales rep, or a staff member with no track recorded
// (every staff member before the Team redesign was a caller), gets the
// sales home; a designer, developer, marketer or operations person gets
// their own work from the Task Desk inbox. A first-run person sees the
// welcome walkthrough above it until each step is saved by the server.

export function StaffHome({ membershipId }: { membershipId: string }) {
  const [r, reload] = useResource<any>('/api/team/onboarding/me');
  return (
    <View r={r} retry={reload} loading="Loading your workspace">
      {(d) => {
        const welcome = (d.welcome as Array<{ status: string | null }>).some((s) => !s.status);
        const sales = !d.track || d.track === 'sales';
        return (
          <div className="staff-home" style={{ display: 'grid', gap: 24 }}>
            {welcome ? <section className="tm-card" aria-label="Welcome"><Welcome d={d} /></section> : null}
            {sales ? <SalesHome /> : (
              <div className="mbm-page">
                <header className="mbm-page-head">
                  <p className="eyebrow">Your work</p>
                  <h1>Your workspace</h1>
                </header>
                <TaskDeskHome rest={[]} who={{ role: 'staff', membershipId }} />
              </div>
            )}
          </div>
        );
      }}
    </View>
  );
}
