// us-atlas ships TopoJSON files without type declarations; the map reads
// them as plain data (see map.tsx).
declare module 'us-atlas/counties-10m.json' {
  const topology: unknown;
  export default topology;
}
