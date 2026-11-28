// Intensity layers for the dashboard map, built in the browser from the reports the map already has. Every zoom
// stage counts the same reports, so a ward's number always matches the reports inside it, and the time-lapse
// (which filters reports by date) works at every stage without another request.
import { contourDensity } from "d3-contour";

const weightOf = (f, bySeverity) => (bySeverity ? Number(f.properties.severity) || 0.5 : 1);

// `t` (0..1) is the colour position: the busiest ward in view is 1, and even one report starts at 0.15 so it
// never disappears into the base map.
const level = (v, max) => (max > 0 ? 0.15 + 0.85 * (v / max) : 0);

// ---- Hot zones -------------------------------------------------------------------------------------------------
// Smooth areas around places where reports gather (kernel density + filled contours, like a weather map). Each
// report spreads over the ground with a Gaussian of ZONE_SIGMA_M; zones are drawn where that spread reaches
// fixed levels. The levels are multiples of one lone report's peak, so they mean the same thing everywhere:
// a lone report gets a faint zone about 200 m wide, a few reports close together build a red core.
export const ZONE_SIGMA_M = 70;
const ZONE_LEVELS = [
  [0.35, 0.22], // [level × one report's peak, colour position t]
  [1.4, 0.45],
  [2.6, 0.7],
  [4.5, 0.95],
];
const GROUP_M = 1000; // reports more than ~1 km from all others get their own small grid
const PAD_M = 4 * ZONE_SIGMA_M;
const MAX_CELLS = 600; // per side; wider groups use a coarser grid
const M_PER_DEG_LAT = 110574;

// Reports that touch through ~1 km squares form one group, so a city with two busy areas computes two small
// grids instead of one grid covering the empty land between them.
function groups(feats) {
  const cell = new Map();
  for (const f of feats) {
    const [lon, lat] = f.geometry.coordinates;
    const k = `${Math.floor((lon * 111320 * 0.915) / GROUP_M)}:${Math.floor((lat * M_PER_DEG_LAT) / GROUP_M)}`;
    (cell.get(k) || cell.set(k, []).get(k)).push(f);
  }
  const seen = new Set();
  const out = [];
  for (const start of cell.keys()) {
    if (seen.has(start)) continue;
    const stack = [start];
    const members = [];
    seen.add(start);
    while (stack.length) {
      const k = stack.pop();
      members.push(...cell.get(k));
      const [x, y] = k.split(":").map(Number);
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++) {
          const n = `${x + dx}:${y + dy}`;
          if (cell.has(n) && !seen.has(n)) seen.add(n), stack.push(n);
        }
    }
    out.push(members);
  }
  return out;
}

// Shoelace sum, positive for a clockwise ring (x = longitude east, y = latitude north).
const signedArea = (ring) => {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return a / 2;
};
// GeoJSON (RFC 7946): outer rings counter-clockwise, holes clockwise.
const wind = (ring, ccw) => ((signedArea(ring) < 0) === ccw ? ring : ring.slice().reverse());
function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const peakCache = new Map();
// The density at the centre of one lone report, for a given grid scale (d3 reports density per square grid unit).
function onePeak(unitM, bandwidth) {
  if (!peakCache.has(unitM)) {
    const span = Math.ceil((2 * PAD_M) / unitM);
    const est = contourDensity().x((d) => d[0]).y((d) => d[1]).size([span, span]).cellSize(4).bandwidth(bandwidth);
    peakCache.set(unitM, est.contours([[span / 2, span / 2]]).max);
  }
  return peakCache.get(unitM);
}

export function hotZones(feats, bySeverity = false) {
  const features = [];
  for (const members of groups(feats)) {
    const lons = members.map((f) => f.geometry.coordinates[0]);
    const lats = members.map((f) => f.geometry.coordinates[1]);
    const west = Math.min(...lons);
    const north = Math.max(...lats);
    const kx = 111320 * Math.cos(((north + Math.min(...lats)) / 2) * (Math.PI / 180)); // metres per degree of longitude here
    const widthM = (Math.max(...lons) - west) * kx + 2 * PAD_M;
    const heightM = (north - Math.min(...lats)) * M_PER_DEG_LAT + 2 * PAD_M;
    const unitM = Math.max(5, Math.ceil(Math.max(widthM, heightM) / (MAX_CELLS * 4))); // a grid cell is 4 units
    const bandwidth = ZONE_SIGMA_M / unitM;
    // Local flat coordinates in grid units (x east, y south), accurate to well under 1% over a few km.
    const toGrid = ([lon, lat]) => [((lon - west) * kx + PAD_M) / unitM, ((north - lat) * M_PER_DEG_LAT + PAD_M) / unitM];
    const toLonLat = ([x, y]) => [west + (x * unitM - PAD_M) / kx, north - (y * unitM - PAD_M) / M_PER_DEG_LAT];
    const est = contourDensity()
      .x((d) => d.g[0])
      .y((d) => d.g[1])
      .weight((d) => d.w)
      .size([Math.ceil(widthM / unitM), Math.ceil(heightM / unitM)])
      .cellSize(4)
      .bandwidth(bandwidth);
    const pts = members.map((f) => ({ g: toGrid(f.geometry.coordinates), w: weightOf(f, bySeverity) }));
    const contours = est.contours(pts);
    const peak = onePeak(unitM, bandwidth);
    ZONE_LEVELS.forEach(([k, t], band) => {
      if (contours.max < k * peak) return;
      for (const poly of contours(k * peak).coordinates) {
        const rings = poly.map((ring, i) => wind(ring.map(toLonLat), i === 0));
        features.push({ type: "Feature", geometry: { type: "Polygon", coordinates: rings }, properties: { band, t } });
      }
    });
  }
  features.sort((a, b) => a.properties.band - b.properties.band);
  features.forEach((f, i) => (f.id = i)); // MapLibre feature id: a tap looks the full zone up by it
  return { type: "FeatureCollection", features };
}

// How many reports lie inside one zone. Done on tap for that zone only: counting every zone while drawing costs
// seconds with thousands of reports.
export function countInZone(zone, feats) {
  const [outer, ...holes] = zone.geometry.coordinates;
  const xs = outer.map((c) => c[0]);
  const ys = outer.map((c) => c[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let n = 0;
  for (const f of feats) {
    const p = f.geometry.coordinates;
    if (p[0] < x0 || p[0] > x1 || p[1] < y0 || p[1] > y1) continue;
    if (inRing(p, outer) && !holes.some((h) => inRing(p, h))) n += 1;
  }
  return n;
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
