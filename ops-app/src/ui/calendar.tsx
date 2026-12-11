import { useState } from 'react';
import { Badge, Empty, View, useResource } from '../lib';
import './calendar.css';

// The team calendar (MB-2.15), reached from Overview's Today's schedule.
// An agenda of booked calls and meetings, one heading per day, in the
// organization's time zone. Owners and managers see everyone's; staff see the
// ones they organize (the server decides, GET /api/calendar).
type Appt = { id: string; startsAt: string; endsAt: string | null; status: string; clientName: string; organizer: string; conference: boolean; title: string; href: string };
type Cal = { timezone: string; from: string; days: number; prev: string; next: string; scope: 'everyone' | 'mine'; appointments: Appt[] };

const SPANS: Array<[number, string]> = [[1, 'Day'], [7, 'Week'], [14, 'Two weeks'], [30, '30 days']];

export function CalendarPage() {
  const [from, setFrom] = useState<string | null>(null);
  const [days, setDays] = useState(7);
  const [r, reload] = useResource<Cal>(`/api/calendar?days=${days}${from ? `&from=${from}` : ''}`);
  return (
    <div className="stack mbm-cal">
      <div className="row mbm-cal-bar" role="group" aria-label="Calendar range">
        <button type="button" className="secondary" disabled={r.state !== 'ready'} onClick={() => r.state === 'ready' && setFrom(r.data.prev)}>Previous</button>
        <button type="button" className="secondary" onClick={() => setFrom(null)}>Today</button>
        <button type="button" className="secondary" disabled={r.state !== 'ready'} onClick={() => r.state === 'ready' && setFrom(r.data.next)}>Next</button>
        <label className="mbm-cal-span">
          <span>Show</span>
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {SPANS.map(([n, l]) => <option key={n} value={n}>{l}</option>)}
          </select>
        </label>
      </div>
      <View r={r} retry={reload} loading="Loading the calendar">
        {(d) => <Agenda d={d} />}
      </View>
    </div>
  );
}

function Agenda({ d }: { d: Cal }) {
  const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: d.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const dayName = new Intl.DateTimeFormat(undefined, { timeZone: d.timezone, weekday: 'long', month: 'long', day: 'numeric' });
  const clock = new Intl.DateTimeFormat(undefined, { timeZone: d.timezone, hour: 'numeric', minute: '2-digit' });
  const groups = new Map<string, Appt[]>();
  for (const a of d.appointments) {
    const k = dayKey.format(new Date(a.startsAt));
    groups.set(k, [...(groups.get(k) ?? []), a]);
  }
  const [y, m, dd] = d.from.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1, dd + d.days - 1));
  const range = d.days === 1
    ? dayName.format(new Date(Date.UTC(y, m - 1, dd, 12)))
    : `${dayName.format(new Date(Date.UTC(y, m - 1, dd, 12)))} – ${dayName.format(new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), last.getUTCDate(), 12)))}`;
  return (
    <>
      <p className="muted small">{range} · times in {d.timezone.replace(/_/g, ' ')} · {d.scope === 'everyone' ? 'everyone’s appointments' : 'appointments you organize'}</p>
      {!d.appointments.length ? (
        <Empty title="Nothing booked in this range" why="Calls booked from Outreach and meetings scheduled on a company show here." />
      ) : [...groups.entries()].map(([k, rows]) => (
        <section key={k} className="mbm-cal-day" aria-label={dayName.format(new Date(rows[0].startsAt))}>
          <h2 className="mbm-h-sm">{dayName.format(new Date(rows[0].startsAt))}</h2>
          <ul className="mbm-card mbm-cal-list">
            {rows.map((a) => (
              <li key={a.id} className={a.status === 'cancelled' || a.status === 'no_show' ? 'mbm-cal-off' : undefined}>
                <time dateTime={a.startsAt} className="mbm-cal-time">
                  {clock.format(new Date(a.startsAt))}{a.endsAt ? <span className="muted"> – {clock.format(new Date(a.endsAt))}</span> : null}
                </time>
                <div className="mbm-cal-what">
                  <a href={a.href}>{a.title} · {a.clientName}</a>
                  <span className="muted small">{a.organizer}{a.conference ? ' · video link' : ''}</span>
                </div>
                {a.status !== 'confirmed' && a.status !== 'reserved' ? <Badge v={a.status} /> : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
