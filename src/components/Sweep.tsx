import type { CSSProperties } from 'react';

/** The angled light-sweep treatment behind the hero and the closing CTAs.
 *  Four stacked layers: a clipped tonal wedge, a hairline streak, a blurred
 *  glare along it, and (hero only) a soft corner bloom.
 *
 *  Extracted because the design uses it three times with different angles
 *  and clip geometry — inlining it three times is how the three copies
 *  drift apart. Purely decorative, so it's aria-hidden and never
 *  interactive. */
export function Sweep({
  clip,
  streakLeft,
  angle,
  glareWidth,
  glareBlur,
  streakOpacity = 0.5,
  bloom = false,
}: {
  clip: string;
  streakLeft: string;
  angle: number;
  glareWidth: number;
  glareBlur: number;
  streakOpacity?: number;
  bloom?: boolean;
}) {
  const rotated: CSSProperties = {
    position: 'absolute',
    top: '-30%',
    left: streakLeft,
    height: '170%',
    transform: `rotate(${angle}deg)`,
    transformOrigin: 'top center',
  };

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }} aria-hidden="true">
      <div style={{ position: 'absolute', inset: 0, background: 'var(--sweep)', clipPath: clip }} />
      <div
        style={{
          ...rotated,
          width: 2,
          background: `linear-gradient(to bottom, transparent, color-mix(in oklab, var(--color-accent) ${Math.round(
            streakOpacity * 100,
          )}%, transparent) 50%, transparent)`,
          filter: 'blur(1px)',
        }}
      />
      <div
        style={{
          ...rotated,
          width: glareWidth,
          background: 'linear-gradient(to right, var(--glare), var(--glare0))',
          filter: `blur(${glareBlur}px)`,
        }}
      />
      {bloom && (
        <div
          style={{
            position: 'absolute',
            top: -220,
            left: -160,
            width: 640,
            height: 640,
            borderRadius: '50%',
            background: 'radial-gradient(circle, var(--bloom), rgba(0,0,0,0) 68%)',
          }}
        />
      )}
    </div>
  );
}
