import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { feature } from 'topojson-client';
import { geoAlbersUsa, geoPath } from 'd3-geo';
import type { Feature, Geometry } from 'geojson';

// Interactive US map for Find leads. Boundaries: US Census Bureau
// cartographic boundary files (1:10m) as packaged by us-atlas (ISC),
// drawn with d3-geo's Albers USA projection as plain SVG. The boundary
// data (~0.8 MB, ~0.3 MB gzipped) is a separate chunk loaded only when
// this map is shown. The SVG is a visual aid: every action on it has a
// keyboard equivalent next to it (state select, county search and list).

type Topo = { objects: { states: unknown; counties: unknown } } & Record<string, unknown>;
let atlas: Promise<Topo> | null = null;
/** The one projection every layer uses (states, counties, cities, radius). */
export const projection = () => geoAlbersUsa().scale(1300).translate([487.5, 305]);
export const loadAtlas = () => (atlas ??= import('us-atlas/counties-10m.json').then((m) => (m.default ?? m) as unknown as Topo));

export const STATE_FIPS: Record<string, string> = {
  AL: '01', AK: '02', AZ: '04', AR: '05', CA: '06', CO: '08', CT: '09', DE: '10', DC: '11', FL: '12', GA: '13', HI: '15', ID: '16', IL: '17', IN: '18', IA: '19', KS: '20', KY: '21',
  LA: '22', ME: '23', MD: '24', MA: '25', MI: '26', MN: '27', MS: '28', MO: '29', MT: '30', NE: '31', NV: '32', NH: '33', NJ: '34', NM: '35', NY: '36', NC: '37', ND: '38', OH: '39',
  OK: '40', OR: '41', PA: '42', RI: '44', SC: '45', SD: '46', TN: '47', TX: '48', UT: '49', VT: '50', VA: '51', WA: '53', WV: '54', WI: '55', WY: '56',
};
const ABBR = Object.fromEntries(Object.entries(STATE_FIPS).map(([a, f]) => [f, a]));

export interface County { fips: string; name: string; state: string; d: string }
export interface Atlas { states: Array<{ fips: string; abbr: string; name: string; d: string; bounds: [[number, number], [number, number]] }>; counties: County[] }

export function useAtlas(): Atlas | null | 'error' {
  const [a, setA] = useState<Atlas | null | 'error'>(null);
  useEffect(() => {
    let live = true;
    loadAtlas().then((topo) => {
      const path = geoPath(projection());
      const fc = (o: unknown) => (feature(topo as never, o as never) as unknown as { features: Array<Feature<Geometry, { name: string }> & { id: string }> }).features;
      const states = fc(topo.objects.states).filter((f) => ABBR[f.id]).map((f) => ({ fips: f.id, abbr: ABBR[f.id], name: f.properties.name, d: path(f) ?? '', bounds: path.bounds(f) as [[number, number], [number, number]] }));
      const counties = fc(topo.objects.counties).filter((f) => ABBR[f.id.slice(0, 2)]).map((f) => ({ fips: f.id, name: f.properties.name, state: ABBR[f.id.slice(0, 2)], d: path(f) ?? '' }));
      if (live) setA({ states, counties });
    }, () => { if (live) setA('error'); });
    return () => { live = false; };
  }, []);
  return a;
}

export type Status = 'untouched' | 'working' | 'worked';
export interface MapPoint { name: string; lat: number; lng: number }
export interface MapCircle { lat: number; lng: number; miles: number }

/** Screen pixels per mile at a point (the projection is not uniform). */
function pxPerMile(lat: number, lng: number): number {
  const p = projection();
  const a = p([lng, lat]), b = p([lng, lat + 1 / 69]);
  return a && b ? Math.hypot(b[0] - a[0], b[1] - a[1]) : 0;
}

export function USMap({ atlas, focus, onFocus, stateStatus, countyStatus, selected, onToggle, demand, points = [], circle = null, zoom = null, onPick }: {
  atlas: Atlas; focus: string | null; onFocus: (abbr: string | null) => void;
  stateStatus: Record<string, Status>; countyStatus: Record<string, Status>; selected: string[]; onToggle: (c: County) => void; demand: Set<string>;
  /** City markers (places with coordinates) when a state is open. */
  points?: MapPoint[];
  /** Radius search circle. */
  circle?: MapCircle | null;
  /** City-level zoom: a point and how many miles around it to show. */
  zoom?: MapCircle | null;
  /** Pick-a-point mode for the radius centre: clicks set the point instead of selecting counties. */
  onPick?: (lat: number, lng: number) => void;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const st = focus ? atlas.states.find((s) => s.abbr === focus) : null;
  const counties = useMemo(() => (focus ? atlas.counties.filter((c) => c.state === focus) : []), [atlas, focus]);
  const proj = useMemo(() => projection(), []);
  const zc = zoom ? proj([zoom.lng, zoom.lat]) : null;
  const view = zc && zoom ? (() => { const half = Math.max(zoom.miles, 8) * 1.3 * pxPerMile(zoom.lat, zoom.lng); return `${zc[0] - half} ${zc[1] - half} ${2 * half} ${2 * half}`; })()
    : st ? (() => { const [[x0, y0], [x1, y1]] = st.bounds; const pad = Math.max(x1 - x0, y1 - y0) * 0.06; return `${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`; })() : '0 0 975 610';
  const stroke = zc && zoom ? Math.max(zoom.miles, 8) * pxPerMile(zoom.lat, zoom.lng) / 300 : st ? Math.max((st.bounds[1][0] - st.bounds[0][0]) / 500, 0.15) : 0.6;
  const cc = circle ? proj([circle.lng, circle.lat]) : null;
  const pick = (e: MouseEvent<SVGSVGElement>) => {
    if (!onPick || !ref.current) return;
    const m = ref.current.getScreenCTM();
    if (!m) return;
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    const ll = proj.invert?.([pt.x, pt.y]);
    if (ll) onPick(Math.round(ll[1] * 1e4) / 1e4, Math.round(ll[0] * 1e4) / 1e4);
  };
  return (
    <svg ref={ref} className={`or-map${onPick ? ' picking' : ''}`} viewBox={view} role="img" onClick={onPick ? pick : undefined}
      aria-label={zoom ? `Map zoomed to ${Math.round(zoom.miles)} miles around ${zoom.lat}, ${zoom.lng}` : st ? `Map of ${st.name} counties with campaign coverage` : 'Map of the United States with campaign coverage by state'}>
      <defs>
        <pattern id="or-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" stroke="#1f4e99" strokeWidth={st ? stroke * 3 : 1.5} />
        </pattern>
      </defs>
      {!st ? atlas.states.map((s) => (
        <path key={s.fips} d={s.d} className={`st ${stateStatus[s.abbr] ?? 'untouched'}`} strokeWidth={stroke} onClick={() => onFocus(s.abbr)}><title>{s.name}</title></path>
      )) : (
        <>
          {counties.map((c) => (
            <path key={c.fips} d={c.d} className={`ct ${countyStatus[c.name] ?? 'untouched'}${selected.includes(c.name) ? ' sel' : ''}`} strokeWidth={selected.includes(c.name) ? stroke * 4 : stroke} onClick={onPick ? undefined : () => onToggle(c)}>
              <title>{`${c.name} County: ${countyStatus[c.name] ?? 'untouched'}${selected.includes(c.name) ? ', selected' : ''}`}</title>
            </path>
          ))}
          {counties.filter((c) => demand.has(c.fips)).map((c) => <path key={`d${c.fips}`} d={c.d} fill="url(#or-hatch)" className="demand" pointerEvents="none" />)}
          <path d={st.d} className="st-outline" strokeWidth={stroke * 2.5} pointerEvents="none" />
          {points.map((p) => { const xy = proj([p.lng, p.lat]); return xy ? <circle key={`${p.name}${p.lat}`} className="city" cx={xy[0]} cy={xy[1]} r={stroke * 2.2} pointerEvents="none"><title>{p.name}</title></circle> : null; })}
        </>
      )}
      {cc && circle ? <circle className="radius" cx={cc[0]} cy={cc[1]} r={circle.miles * pxPerMile(circle.lat, circle.lng)} strokeWidth={stroke * 2} pointerEvents="none" /> : null}
      {cc ? <circle className="radius-c" cx={cc[0]} cy={cc[1]} r={stroke * 3} pointerEvents="none" /> : null}
    </svg>
  );
}
