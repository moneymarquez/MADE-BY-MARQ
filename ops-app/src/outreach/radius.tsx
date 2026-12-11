import { useState } from 'react';
import type { MapCircle } from './map';
import { Toggle } from './ui';

// City and radius prospecting on Find leads (MB-4.10). Cities come from the
// places list (the seed list, plus the Census places file when the owner
// has imported it). A radius is miles around a point: a city centre (when
// coordinates are known), a typed latitude/longitude, or a point picked on
// the map. Both feed the same discovery search below; the server checks
// dialing territories for the counties the circle touches.

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface RadiusValue { lat: number; lng: number; miles: number; label: string | null }

export function CityRadius({ focus, places, cities, setCities, radius, setRadius, picking, setPicking, setZoom }: {
  focus: string; places: any | null; cities: string[]; setCities: (c: string[]) => void;
  radius: RadiusValue | null; setRadius: (r: RadiusValue | null) => void; picking: boolean; setPicking: (v: boolean) => void; setZoom: (z: MapCircle | null) => void;
}) {
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const list: any[] = places?.places ?? [];
  const withCoords = list.filter((p) => p.lat !== null);
  const find = (name: string) => list.find((p) => p.name.toLowerCase() === name.trim().toLowerCase());
  const addCity = () => {
    const hit = find(q);
    if (!hit) { setMsg(`No place named "${q}" in ${focus}'s place list.`); return; }
    setMsg(null);
    if (!cities.includes(hit.name)) setCities([...cities, hit.name]);
    if (hit.lat !== null) setZoom({ lat: hit.lat, lng: hit.lng, miles: radius?.miles ?? 10 });
    setQ('');
  };
  const set = (p: Partial<RadiusValue>) => setRadius({ lat: radius?.lat ?? 0, lng: radius?.lng ?? 0, miles: radius?.miles ?? 10, label: radius?.label ?? null, ...p });
  const centreOn = (name: string) => {
    const hit = withCoords.find((p) => p.name === name);
    if (!hit) return;
    const r = { lat: hit.lat, lng: hit.lng, miles: radius?.miles ?? 10, label: hit.name };
    setRadius(r);
    setZoom({ lat: r.lat, lng: r.lng, miles: r.miles });
  };
  const valid = radius && Number.isFinite(radius.lat) && Number.isFinite(radius.lng) && radius.miles >= 0.5 && radius.miles <= 100 && !(radius.lat === 0 && radius.lng === 0);
  return (
    <div className="or-cityradius">
      <form className="or-county-search" onSubmit={(e) => { e.preventDefault(); addCity(); }}>
        <label className="or-field"><span>Find a city</span><input list="or-places" value={q} onChange={(e) => setQ(e.target.value)} placeholder="City or town name" /></label>
        <datalist id="or-places">{list.map((p) => <option key={`${p.name}|${p.county}`} value={p.name} />)}</datalist>
        <button type="submit" className="secondary">Add city</button>
      </form>
      {msg ? <p className="note err" role="alert">{msg}</p> : null}
      {cities.length ? (
        <p className="small"><strong>Cities:</strong> {cities.map((c) => (
          <span key={c} className="or-chip">{c} <button type="button" className="link" aria-label={`Remove ${c}`} onClick={() => setCities(cities.filter((x) => x !== c))}>×</button></span>
        ))}</p>
      ) : null}
      <p className="or-muted small">{places ? places.note : 'Loading places…'}</p>
      <Toggle on={Boolean(radius)} onChange={(v) => { setPicking(false); if (v) { const c = withCoords[0]; setRadius(c ? { lat: c.lat, lng: c.lng, miles: 10, label: c.name } : { lat: 0, lng: 0, miles: 10, label: null }); if (c) setZoom({ lat: c.lat, lng: c.lng, miles: 10 }); } else { setRadius(null); setZoom(null); } }} label="Radius search" />
      {radius ? (
        <fieldset className="or-radius">
          <legend className="sr-only">Radius</legend>
          {withCoords.length ? (
            <label className="or-field"><span>Centre on a city</span>
              <select value={radius.label && withCoords.some((p) => p.name === radius.label) ? radius.label : ''} onChange={(e) => centreOn(e.target.value)}>
                <option value="">Typed or picked point</option>
                {withCoords.map((p) => <option key={`${p.name}|${p.lat}`} value={p.name}>{p.name}{p.county ? ` (${p.county})` : ''}</option>)}
              </select></label>
          ) : null}
          <div className="or-dt">
            <label className="or-field"><span>Latitude</span><input type="number" step="0.0001" min={-90} max={90} value={radius.lat || ''} onChange={(e) => set({ lat: Number(e.target.value), label: null })} /></label>
            <label className="or-field"><span>Longitude</span><input type="number" step="0.0001" min={-180} max={180} value={radius.lng || ''} onChange={(e) => set({ lng: Number(e.target.value), label: null })} /></label>
            <label className="or-field"><span>Miles</span><input type="number" step="0.5" min={0.5} max={100} value={radius.miles} onChange={(e) => { set({ miles: Number(e.target.value) }); }} /></label>
          </div>
          <div className="or-row-actions">
            <Toggle on={picking} onChange={setPicking} label="Pick the centre on the map" />
            {valid ? <button type="button" className="secondary sm" onClick={() => setZoom({ lat: radius.lat, lng: radius.lng, miles: radius.miles })}>Zoom to radius</button> : null}
          </div>
          <p className="small">{valid ? `${radius.miles} miles around ${radius.label ?? `${radius.lat}, ${radius.lng}`}. Businesses outside the circle, or without coordinates, are left out of the search.` : 'Give a centre (a city, coordinates or a point on the map) and 0.5 to 100 miles.'}</p>
        </fieldset>
      ) : null}
    </div>
  );
}
