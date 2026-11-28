// Intensity layers for the dashboard map, built in the browser from the reports the map already has. Every zoom
// stage counts the same reports, so a ward's number always equals the sum of its hexagons, and the time-lapse
// (which filters reports by date) works at every stage without another request.

const R = 6378137; // Web Mercator sphere radius, metres
// Hexagon edge in Mercator metres. Mercator stretches ground distance by 1/cos(latitude); scaling at the service
// area's mid latitude (23.72° N) keeps the edge within 3% of 100 m anywhere in Bangladesh.
export const HEX_EDGE_M = 100;
export const HEX_ACROSS_M = Math.round(HEX_EDGE_M * Math.sqrt(3)); // flat side to flat side, about 170 m
const S = HEX_EDGE_M / Math.cos((23.72 * Math.PI) / 180);
const SQRT3 = Math.sqrt(3);

const toMerc = (lon, lat) => [(R * lon * Math.PI) / 180, R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))];
const toLonLat = (x, y) => [(x / R) * (180 / Math.PI), (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI)];

// Flat-top hexagons in axial coordinates (q, r), rounded through cube coordinates so every point lands in exactly
// one hexagon (https://www.redblobgames.com/grids/hexagons/).
function hexOf(x, y) {
  const fq = ((2 / 3) * x) / S;
  const fr = ((-1 / 3) * x + (SQRT3 / 3) * y) / S;
  const fs = -fq - fr;
  let q = Math.round(fq);
  let r = Math.round(fr);
  const s = Math.round(fs);
  const dq = Math.abs(q - fq);
  const dr = Math.abs(r - fr);
  const ds = Math.abs(s - fs);
  if (dq > dr && dq > ds) q = -r - s;
  else if (dr > ds) r = -q - s;
  return [q, r];
}

function hexRing(q, r) {
  const cx = S * 1.5 * q;
  const cy = S * SQRT3 * (r + q / 2);
  const ring = [];
  for (let i = 0; i <= 6; i++) {
    const a = (Math.PI / 3) * (i % 6);
    ring.push(toLonLat(cx + S * Math.cos(a), cy + S * Math.sin(a)));
  }
  return ring;
}

const weightOf = (f, bySeverity) => (bySeverity ? Number(f.properties.severity) || 0.5 : 1);

// `t` (0..1) is the colour position: the busiest hexagon in view is 1, and even one report starts at 0.15 so it
// never disappears into the base map.
const level = (v, max) => (max > 0 ? 0.15 + 0.85 * (v / max) : 0);

export function hexBins(feats, bySeverity = false) {
  const bins = new Map();
  for (const f of feats) {
    const [q, r] = hexOf(...toMerc(...f.geometry.coordinates));
    const k = `${q},${r}`;
    const b = bins.get(k) || { q, r, count: 0, value: 0 };
    b.count += 1;
    b.value += weightOf(f, bySeverity);
    bins.set(k, b);
  }
  const max = Math.max(0, ...[...bins.values()].map((b) => b.value));
  return {
    type: "FeatureCollection",
    features: [...bins.values()].map((b) => ({
      type: "Feature",
      geometry: { type: "Polygon", coordinates: [hexRing(b.q, b.r)] },
      properties: { count: b.count, t: level(b.value, max) },
    })),
  };
}

// Ward shapes (from /api/wards/shapes) with this view's report count for each ward.
export function wardCounts(shapes, feats, bySeverity = false) {
  const n = new Map();
  const v = new Map();
  for (const f of feats) {
    const id = f.properties.ward_id;
    if (id == null) continue;
    n.set(id, (n.get(id) || 0) + 1);
    v.set(id, (v.get(id) || 0) + weightOf(f, bySeverity));
  }
  const max = Math.max(0, ...v.values());
  return {
    type: "FeatureCollection",
    features: (shapes?.features || []).map((w) => {
      const id = w.properties.ward_id;
      return { ...w, id, properties: { ...w.properties, count: n.get(id) || 0, t: n.get(id) ? level(v.get(id), max) : 0 } };
    }),
  };
}

// The bounding box of a (Multi)Polygon, for "zoom to this ward".
export function bboxOf(geometry) {
  let w = 180;
  let s = 90;
  let e = -180;
  let n = -90;
  const walk = (c) => {
    if (typeof c[0] === "number") {
      w = Math.min(w, c[0]);
      e = Math.max(e, c[0]);
      s = Math.min(s, c[1]);
      n = Math.max(n, c[1]);
    } else c.forEach(walk);
  };
  walk(geometry.coordinates);
  return [
    [w, s],
    [e, n],
  ];
}
