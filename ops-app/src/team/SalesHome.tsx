import { View, useResource, when } from '../lib';
import { Columns, shortDay } from './ui';
import './team.css';

// Sales rep home (§13). Mount it for staff on the sales track (the Home
// owner decides where). Every number comes from GET /api/team/sales-home,
// which is scoped to the signed-in rep; a part that has no data source yet
// says so instead of showing a made-up number.

const greet = (tz: string) => {
  let h = new Date().getHours();
  try { h = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: tz }).format(new Date())); } catch { /* browser time */ }
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
};

export function SalesHome() {
  const [r, reload] = useResource<any>('/api/team/sales-home');
  return (
    <div className="sh">
      <View r={r} retry={reload} loading="Loading your day">
        {(d) => {
          const made = d.goal.made as number | null;
          const pct = made === null || !d.goal.value ? 0 : Math.min(100, Math.round((made / d.goal.value) * 100));
          const f = d.followUps as { overdue: number; today: number; upcoming: number } | null;
          return (
            <>
              <header>
                <h1 className="sh-greet">{greet(d.timezone)}, {d.name}</h1>
                {d.policy.source === 'inactive' ? <p className="tm-note" role="status">{d.policy.inactiveReason ?? 'Calling is not switched on for you yet.'}</p> : null}
              </header>
              <section className="tm-card" aria-labelledby="sh-goal">
                <h2 id="sh-goal">Today’s call goal</h2>
                {made === null ? <p className="tm-sub">Not available: {d.goal.reason}</p> : (
                  <div className="sh-goal">
                    <p className="tm-sub" style={{ marginTop: 8 }}><strong>{made}</strong> of {d.goal.value} calls made</p>
                    <div className="sh-track" role="progressbar" aria-label="Calls made today" aria-valuemin={0} aria-valuemax={d.goal.value} aria-valuenow={Math.min(made, d.goal.value)}><span style={{ width: `${pct}%` }} /></div>
                  </div>
                )}
              </section>
              <section className="tm-card" aria-labelledby="sh-pri">
                <h2 id="sh-pri">Priorities</h2>
                <ul className="sh-pri" style={{ marginTop: 8 }}>
                  <li><a href="/app/outreach/calls"><span>Continue calling<small>{made === null ? 'Open your call queue' : `${Math.max(0, d.goal.value - made)} calls left to reach today’s goal`}</small></span><span aria-hidden="true">›</span></a></li>
                  <li><a href="/app/outreach/follow-ups"><span>Follow-ups<small>{f ? `${f.overdue} overdue · ${f.today} due today · ${f.upcoming} later` : 'Not available yet'}</small></span><span aria-hidden="true">›</span></a></li>
                  <li><a href="/app/outreach/calls"><span>Appointments<small>{d.appointments ? (d.appointments.next[0] ? `Next: ${d.appointments.next[0].business}, ${when(d.appointments.next[0].startsAt, d.timezone)}` : 'No upcoming appointments') : 'Not available yet'}</small></span><span aria-hidden="true">›</span></a></li>
                </ul>
              </section>
              <section className="tm-card" aria-labelledby="sh-week">
                <h2 id="sh-week">Meetings booked per week</h2>
                {d.weeklyMeetings ? (
                  <div style={{ marginTop: 16 }}><Columns label="Meetings booked per week, last 8 weeks" points={d.weeklyMeetings.map((w: any) => ({ label: shortDay(w.weekOf), value: w.meetings }))} /></div>
                ) : <p className="tm-sub">Not available: {d.reason}</p>}
              </section>
              <nav aria-label="Sales shortcuts" className="sh-links">
                <a href="/app/outreach/calls">Outreach</a>
                <a href="/app/taskdesk">Assignments</a>
                <a href="/app/team">Team communication</a>
                <a href="/app/team/academy">Training</a>
                <a href="/app/team/compensation">My compensation</a>
              </nav>
            </>
          );
        }}
      </View>
    </div>
  );
}
