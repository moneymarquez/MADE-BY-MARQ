import { useCallback, useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { confirmBooking, fetchSlots, ApiError } from '../api';
import type { ScheduleDay } from '../api';
import { Sweep } from '../components/Sweep';
import { clearAudit, getResult } from '../auditStore';
import { navigate } from '../hooks';

// The diagnosis, then the scheduler. The whole page exists to convert a
// finished questionnaire into a booked call.

const shell: CSSProperties = { maxWidth: 860, margin: '0 auto' };

export default function Results() {
  const result = getResult();
  const [days, setDays] = useState<ScheduleDay[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(true);
  const [slotsError, setSlotsError] = useState('');
  const [selected, setSelected] = useState<{ at: string; label: string } | null>(null);
  const [booking, setBooking] = useState(false);
  const [bookedLabel, setBookedLabel] = useState('');
  const [bookError, setBookError] = useState('');

  // Nothing here sets state synchronously: slotsLoading already starts
  // true, and everything else lands after the await. The retry path
  // (reloadSlots) is the only one that needs to flip it back on.
  const loadSlots = useCallback(async () => {
    try {
      const { days: d } = await fetchSlots();
      setDays(d);
      setSlotsError('');
    } catch (err) {
      setSlotsError(err instanceof ApiError ? err.message : 'Could not load available times.');
    } finally {
      setSlotsLoading(false);
    }
  }, []);

  const reloadSlots = useCallback(() => {
    setSlotsLoading(true);
    loadSlots();
  }, [loadSlots]);

  // Wrapped in an async IIFE rather than calling loadSlots() directly so
  // it reads as what it is — a fetch that resolves later — with nothing
  // running synchronously in the effect body at all.
  useEffect(() => {
    void (async () => {
      await loadSlots();
    })();
  }, [loadSlots]);

  // Landing here without a submitted audit (a bookmark, a shared link, a
  // cleared browser) has nothing to show — send them to the start rather
  // than render an empty diagnosis.
  useEffect(() => {
    if (!result) navigate('/audit');
  }, [result]);
  if (!result) return null;

  const confirm = async () => {
    if (!selected) return;
    setBooking(true);
    setBookError('');
    try {
      const res = await confirmBooking(result.audit_id, selected.at);
      setBookedLabel(res.label);
      // The audit is done with; a future visitor on this device should
      // start fresh rather than resume it.
      clearAudit();
    } catch (err) {
      setBookError(err instanceof ApiError ? err.message : 'Could not confirm that time.');
      // A 409 means someone took the slot between load and confirm —
      // refetching is what makes the picker honest again.
      setSelected(null);
      reloadSlots();
    } finally {
      setBooking(false);
    }
  };

  return (
    <main>
      <section style={{ position: 'relative', overflow: 'hidden', borderBottom: '1px solid var(--color-divider)' }}>
        <Sweep
          clip="polygon(100% 0,100% 100%,10% 100%,66% 0)"
          streakLeft="60%"
          angle={21}
          glareWidth={200}
          glareBlur={38}
          streakOpacity={0.45}
        />
        <div
          style={{
            ...shell,
            position: 'relative',
            padding: 'clamp(44px,8cqw,72px) 20px clamp(44px,7cqw,64px)',
          }}
        >
          <div
            style={{
              fontSize: 12,
              letterSpacing: '0.22em',
              textTransform: 'uppercase',
              color: 'var(--label)',
              fontWeight: 600,
              marginBottom: 26,
            }}
          >
            Your audit · {result.audit_ref}
          </div>
          <p
            style={{
              fontSize: 'clamp(21px,3cqw,29px)',
              lineHeight: 1.42,
              color: 'var(--color-text)',
              margin: 0,
              fontFamily: 'var(--font-heading)',
              fontWeight: 400,
            }}
          >
            {/* Split server-side so the core diagnosis can be emphasised
                without the browser parsing model output. When the split
                came back empty, diagnosis_pre holds the whole paragraph. */}
            {result.diagnosis_pre}
            {result.diagnosis_core && (
              <strong style={{ fontWeight: 700, color: 'var(--color-accent)' }}>{result.diagnosis_core}</strong>
            )}
            {result.diagnosis_post}
          </p>
        </div>
      </section>

      <section style={{ ...shell, padding: 'clamp(38px,7cqw,56px) 20px clamp(60px,9cqw,96px)' }}>
        <h2 style={{ fontSize: 'clamp(26px,3.4cqw,36px)', margin: '0 0 10px' }}>
          Pick a time and I'll walk you through it.
        </h2>
        <p style={{ color: 'var(--t4)', margin: '0 0 32px' }}>Twenty minutes with Cristopher. No pitch deck.</p>

        {bookedLabel ? (
          <div
            style={{
              background: 'var(--color-surface)',
              border: '1px solid var(--accent-edge)',
              borderRadius: 16,
              padding: 'clamp(26px,5cqw,34px) clamp(22px,4.5cqw,28px)',
            }}
          >
            <div
              style={{
                fontSize: 12,
                letterSpacing: '0.2em',
                textTransform: 'uppercase',
                color: 'var(--label)',
                fontWeight: 600,
                marginBottom: 14,
              }}
            >
              Confirmed
            </div>
            <h3 style={{ fontSize: 26, margin: '0 0 12px' }}>{bookedLabel}</h3>
            {/* The design promised "email and text". SMS needs a provider
                that isn't in this stack, so the copy says what actually
                happens rather than over-promising. */}
            <p style={{ color: 'var(--t4)', margin: 0 }}>
              You'll get a confirmation by email. If something comes up, just reply to it — it comes straight to me.
            </p>
          </div>
        ) : (
          <div
            style={{
              background: 'var(--color-surface)',
              border: '1px solid var(--color-divider)',
              borderRadius: 16,
              padding: '26px 24px',
            }}
          >
            {slotsLoading && <div style={{ color: 'var(--t5)' }}>Loading times…</div>}
            {slotsError && <div style={{ color: '#c47a7a' }}>{slotsError}</div>}
            {!slotsLoading && !slotsError && days.length === 0 && (
              <div style={{ color: 'var(--t4)' }}>
                No open times in the next few days. Email me at{' '}
                <a href="#/contact">the address on the contact page</a> and we'll find one.
              </div>
            )}

            {days.length > 0 && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(132px,1fr))', gap: 14 }}>
                {days.map((day) => (
                  <div key={day.date}>
                    <div
                      style={{
                        paddingBottom: 12,
                        marginBottom: 12,
                        borderBottom: '1px solid var(--color-divider)',
                      }}
                    >
                      <div
                        style={{
                          fontSize: 12,
                          letterSpacing: '0.14em',
                          textTransform: 'uppercase',
                          color: 'var(--t5)',
                        }}
                      >
                        {day.dow}
                      </div>
                      <div style={{ fontFamily: 'var(--font-heading)', fontWeight: 600, fontSize: 18 }}>
                        {day.label}
                      </div>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {day.slots.map((slot) => {
                        const on = selected?.at === slot.at;
                        return (
                          <button
                            key={slot.at}
                            type="button"
                            aria-pressed={on}
                            onClick={() =>
                              setSelected({ at: slot.at, label: `${day.dow} ${day.label} at ${slot.time}` })
                            }
                            style={{
                              minHeight: 48,
                              padding: '0 6px',
                              fontSize: 14,
                              whiteSpace: 'nowrap',
                              fontFamily: 'var(--font-body)',
                              cursor: 'pointer',
                              borderRadius: 10,
                              background: on ? 'var(--accent-wash)' : 'transparent',
                              color: on ? 'var(--color-accent)' : 'var(--t2)',
                              border: `1px solid ${on ? 'var(--color-accent)' : 'var(--color-divider)'}`,
                            }}
                          >
                            {slot.time}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {days.length > 0 && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={confirm}
                disabled={!selected || booking}
                style={{
                  width: '100%',
                  marginTop: 26,
                  fontFamily: 'var(--font-heading)',
                  fontWeight: 700,
                  fontSize: 18,
                  minHeight: 60,
                  borderRadius: 12,
                  opacity: !selected || booking ? 0.6 : 1,
                  cursor: !selected || booking ? 'default' : 'pointer',
                }}
              >
                {booking ? 'Confirming…' : selected ? `Confirm ${selected.label}` : 'Pick a time above'}
              </button>
            )}
            {bookError && <div style={{ fontSize: 14, color: '#c47a7a', marginTop: 12 }}>{bookError}</div>}
          </div>
        )}
      </section>
    </main>
  );
}
