// MapLibre 6 ships as ES modules only (no default export) and needs its worker URL set once when bundled with Vite.
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { Protocol } from "pmtiles";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { COLUMN_STEPS, HEAT_STOPS, RAMP_STOPS, rampAt } from "./MapControls.jsx";
import { bboxOf, countInZone, hotZones, wardCounts } from "./mapIntensity.js";

const GG = { ink: "#1c3d3d", primary: "#357575", line: "#86c8c8", soft: "#bee1e1", mid: "#4fa3a3", amber: "#b7791f" };
const EMPTY = { type: "FeatureCollection", features: [] };
const CAMERA_3D = { pitch: 50, bearing: -20 };
let protocolAdded = false;
maplibregl.setWorkerUrl(maplibreWorkerUrl);

async function tilesAvailable() {
  try {
    const r = await fetch("/tiles/pilot.pmtiles", { method: "HEAD" });
    return r.ok && !(r.headers.get("content-type") || "").includes("text/html");
  } catch {
    return false;
  }
}

// Base map palettes. Dark mode gets a night map in the Green Guard family, so the dashboard never flashes white.
const PALETTE = {
  light: { bg: "#eef5f5", earth: "#f3f8f8", landuse: "#e4efe9", water: "#cfe3ea", buildings: "#e3ecec", highway: "#cfe0e0", major: "#dbe8e8", minor: "#ffffff", label: "#1c3d3d", halo: "#ffffff", roadLabel: "#4a6b6b" },
  dark: { bg: "#161c23", earth: "#1a2129", landuse: "#1c2826", water: "#1a2a37", buildings: "#222b34", highway: "#3b4856", major: "#323e4a", minor: "#2a343f", label: "#d5dde3", halo: "#151b22", roadLabel: "#a0adb8" },
};

function baseStyle(withTiles) {
  const c = PALETTE[document.documentElement.dataset.theme === "dark" ? "dark" : "light"];
  const layers = [{ id: "bg", type: "background", paint: { "background-color": c.bg } }];
  const sources = {};
  if (withTiles) {
    sources.protomaps = { type: "vector", url: "pmtiles:///tiles/pilot.pmtiles", attribution: "© OpenStreetMap contributors" };
    layers.push(
      { id: "earth", type: "fill", source: "protomaps", "source-layer": "earth", paint: { "fill-color": c.earth } },
      { id: "landuse", type: "fill", source: "protomaps", "source-layer": "landuse", paint: { "fill-color": c.landuse, "fill-opacity": 0.7 } },
      { id: "water", type: "fill", source: "protomaps", "source-layer": "water", paint: { "fill-color": c.water } },
      { id: "buildings", type: "fill", source: "protomaps", "source-layer": "buildings", minzoom: 14, paint: { "fill-color": c.buildings } },
      {
        id: "roads", type: "line", source: "protomaps", "source-layer": "roads",
        paint: { "line-color": ["match", ["get", "kind"], "highway", c.highway, "major_road", c.major, c.minor], "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 14, 2.5, 17, 8] },
      },
      {
        id: "place-labels", type: "symbol", source: "protomaps", "source-layer": "places",
        filter: ["in", ["get", "kind"], ["literal", ["locality", "macrohood", "neighbourhood"]]],
        layout: {
          "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
          "text-font": ["Noto Sans Medium"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 10, 11, 15, 15],
          "text-max-width": 8,
        },
        paint: { "text-color": c.label, "text-halo-color": c.halo, "text-halo-width": 1.5 },
      },
            {
        id: "road-labels", type: "symbol", source: "protomaps", "source-layer": "roads", minzoom: 13,
        filter: ["all", ["has", "name:en"], ["in", ["get", "kind"], ["literal", ["highway", "major_road", "minor_road"]]]],
        layout: {
          "symbol-placement": "line",
          "text-field": ["get", "name:en"],
          "text-font": ["Noto Sans Regular"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 13, 10, 17, 13],
        },
        paint: { "text-color": c.roadLabel, "text-halo-color": c.halo, "text-halo-width": 1.5 },
      },
    );
  }
  return { version: 8, glyphs: `${window.location.origin}/map-fonts/{fontstack}/{range}.pbf`, sources, layers };
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text; // textContent only: data never becomes HTML
  return n;
}

const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const heatColor = ["interpolate", ["linear"], ["heatmap-density"], ...HEAT_STOPS.flat()];

// Semantic zoom (one picture per distance, like a traffic map): zoomed out, each ward is coloured by how many
// reports it has; closer, soft hot zones show where inside the ward reports gather; closest, each report glows over
// about 50 m. Neighbouring stages cross-fade, so there is never a jump. Every stage draws the reports that match
// the dashboard filters (Credible by default), at their exact positions (W18).
const Z_WARDS_END = 13.5; // ward colours and ward labels below this zoom; hot zones, badges and hotspot labels above
const Z_SPOTS = 15.7; // exact glows from here
export function stageAt(z) {
  return z < Z_WARDS_END ? "wards" : z < Z_SPOTS ? "zones" : "spots";
}
const rampColor = ["interpolate", ["linear"], ["get", "t"], ...RAMP_STOPS.flat()];

// Heat spots sized in metres, not pixels, so a report covers about the ground it is about. Web Mercator pixels per
// metre at zoom z: 2^z / (156543.03 * cos(latitude)); the service area is around 23.7° N (≤ 4% error across
// Bangladesh). The size doubles with each zoom level, as the ground does; a small pixel floor keeps a lone report
// visible while it fades in.
const PX_PER_M_Z0 = 1 / (156543.03 * Math.cos((23.72 * Math.PI) / 180));
const SPOT_M = 50;
function metresAt(z, m) {
  return m * PX_PER_M_Z0 * 2 ** z;
}
function spotRadius(min) {
  return ["interpolate", ["exponential", 2], ["zoom"], 14, Math.max(min, metresAt(14, SPOT_M)), 20, metresAt(20, SPOT_M)];
}

// Busy places for the number badges, counted on the reports already loaded (no extra request), in ~330 m squares.
// `spots`: each square plus its 8 neighbours (~1 km across), busiest first, each pinned to its hottest ~60 m spot.
// The top few that don't overlap on screen get a badge (drawOverlays). The heat colour itself no longer depends on
// these counts: it has a fixed strength (see the heat layer), so red means "several reports in the same spot".
const CELL = 0.003;
const NEAR_DEG = 0.00054; // ~60 m in latitude (longitude degrees are ~9% shorter here, hence the 1.09)
function busyPlaces(feats) {
  const cells = new Map();
  for (const f of feats) {
    const [lon, lat] = f.geometry.coordinates;
    const x = Math.floor(lon / CELL);
    const y = Math.floor(lat / CELL);
    const k = `${x}:${y}`;
    const c = cells.get(k) || { x, y, n: 0, pts: [] };
    c.n += 1;
    c.pts.push([lon, lat]);
    cells.set(k, c);
  }
  const spots = [...cells.values()]
    .map((c) => {
      const pts = [];
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++) {
          const o = cells.get(`${c.x + dx}:${c.y + dy}`);
          if (o) pts.push(...o.pts);
        }
      // The badge points at the hottest spot inside the area (the report with the most others within ~60 m),
      // not at the area's average position, which can be empty ground between spots.
      let best = pts[0];
      let bestN = -1;
      for (const a of pts) {
        let k = 0;
        for (const b of pts) if (Math.abs(a[1] - b[1]) < NEAR_DEG && Math.abs(a[0] - b[0]) < NEAR_DEG * 1.09) k++;
        if (k > bestN) (best = a), (bestN = k);
      }
      return { x: c.x, y: c.y, n: pts.length, lon: best[0], lat: best[1] };
    })
    .sort((a, b) => b.n - a.n);
  return { spots: spots.filter((sp) => sp.n >= BADGE_MIN) };
}
const BADGES = 3; // at most this many number badges
const BADGE_MIN = 3; // a place needs at least this many reports to get one

const BADGE_GAP = 56; // px between badge centres
// Hotspot labels that would overlap on screen share one label ("3 hotspots, top score 10"), so no score is lost.
function hotspotLabels(list, project) {
  const groups = [];
  for (const h of [...list].sort((a, b) => b.score - a.score)) {
    const p = project([h.lon, h.lat]);
    const g = groups.find((x) => Math.abs(x.p.x - p.x) < 150 && Math.abs(x.p.y - p.y) < 34);
    if (g) g.n += 1;
    else groups.push({ lat: h.lat, lon: h.lon, score: h.score, n: 1, p });
  }
  return groups.map((g) => ({ ...g, text: g.n > 1 ? `${g.n} hotspots, top score ${Math.round(g.score)}` : `Hotspot, score ${Math.round(g.score)}` }));
}

const MapView = forwardRef(function MapView({ points, wards, grid, hotspots, mode, layers, weightSeverity, until, focus, onOpenReport, onFallback, onStage, gridLabel }, ref) {
  const box = useRef(null);
  const map = useRef(null);
  const loaded = useRef(false);
  const fitted = useRef(false);
  const markers = useRef({ clusters: new Map(), hotspots: [], badges: [], wards: [] });
  const [failed, setFailed] = useState(null);
  const [tiles, setTiles] = useState(null);
  const [tip, setTip] = useState(null);
  // True once the map and its layers exist. The map is created after an async tile check, so data (often already
  // in the screen cache) can arrive first; the effects below re-run when this flips instead of dropping that data.
  const [ready, setReady] = useState(false);
  const latest = useRef({});
  const overlay = useRef(null); // what drawOverlays shows: busy spots, hotspots, and which of them are on
  latest.current = { points, mode, layers, onOpenReport, onStage, gridLabel };
  const stage = useRef(null);
  const shown = useRef({ feats: [], zones: null }); // the reports and zones on screen, for zone tap counts

  useImperativeHandle(ref, () => ({
    zoomIn: () => map.current?.zoomIn(),
    zoomOut: () => map.current?.zoomOut(),
    rotate: (deg) => map.current?.rotateTo((map.current.getBearing() || 0) + deg, { duration: reduceMotion() ? 0 : 300 }),
    tilt: (deg) => map.current?.easeTo({ pitch: Math.max(0, Math.min(70, (map.current.getPitch() || 0) + deg)), duration: reduceMotion() ? 0 : 300 }),
    reset: () => map.current && (reduceMotion() ? map.current.jumpTo(CAMERA_3D) : map.current.easeTo({ ...CAMERA_3D, duration: 700 })),
    fitAll: () => fitTo(latest.current.points?.features || [], true),
    flyTo: (lat, lon, zoom = 15) => (reduceMotion() ? map.current?.jumpTo({ center: [lon, lat], zoom }) : map.current?.flyTo({ center: [lon, lat], zoom })),
  }));

  function zoomToWard(geometry) {
    const m = map.current;
    if (!m) return;
    m.fitBounds(bboxOf(geometry), { padding: 48, maxZoom: 15, duration: reduceMotion() ? 0 : 600 });
  }

  function fitTo(feats, animate) {
    const m = map.current;
    if (!m || !feats.length) return;
    const b = new maplibregl.LngLatBounds();
    feats.forEach((f) => b.extend(f.geometry.coordinates));
    // On phones the map's own buttons float over its top-left corner and the legend over the bottom, so the
    // reports are fitted inside a box that keeps clear of them. The top leaves room for a ward label above a ward.
    const phone = window.matchMedia?.("(max-width: 767px)").matches;
    const padding = phone ? { top: 110, bottom: 72, left: 40, right: 72 } : { top: 80, bottom: 60, left: 60, right: 60 };
    m.fitBounds(b, { padding, maxZoom: 14.5, duration: animate && !reduceMotion() ? 500 : 0 });
  }

 
  // Badges and hotspot labels are spaced by screen distance, so they're redrawn after every zoom.
  function drawOverlays() {
    const m = map.current;
    const o = overlay.current;
    if (!m || !o) return;
    markers.current.badges.forEach((mk) => mk.remove());
    markers.current.badges = [];
    markers.current.hotspots.forEach((mk) => mk.remove());
    markers.current.hotspots = [];
    markers.current.wards.forEach((mk) => mk.remove());
    markers.current.wards = [];
    const st = stageAt(m.getZoom());
    if (st !== stage.current) {
      stage.current = st;
      latest.current.onStage?.(st);
    }
    // Ward labels (zoomed out): busiest wards first; a label that would cover another one is left out.
    if (o.wardLabels && st === "wards") {
      const placed = [];
      for (const w of o.wards) {
        const p = m.project([w.properties.label_lon, w.properties.label_lat]);
        if (placed.some((q) => Math.abs(q.x - p.x) < 140 && Math.abs(q.y - p.y) < 40)) continue;
        placed.push(p);
        const { name_en: name, count } = w.properties;
        const node = el("button", "cp-ward-label hit");
        node.type = "button";
        const pill = el("b", "num", String(count));
        // The count wears its ward's colour, so the colour reads even when the ward is only a few pixels wide.
        pill.style.background = rampAt(w.properties.t);
        pill.style.color = w.properties.t >= 0.6 ? "#fff" : "#1c3d3d";
        node.append(pill, el("span", null, name));
        node.setAttribute("aria-label", `${name}: ${count} ${count === 1 ? "report" : "reports"}. Zoom in.`);
        node.addEventListener("click", (e) => {
          e.stopPropagation();
          zoomToWard(w.geometry);
        });
        // Above the ward, not on it, so a small ward stays visible under its label.
        markers.current.wards.push(new maplibregl.Marker({ element: node, anchor: "bottom", offset: [0, -14] }).setLngLat([w.properties.label_lon, w.properties.label_lat]).addTo(m));
      }
    }
    o.badgeAt = [];
    if (o.badges && st !== "wards") {
      const picked = [];
      for (const sp of o.spots) {
        if (picked.length >= BADGES) break;
        const p = m.project([sp.lon, sp.lat]);
        if (picked.every((q) => Math.hypot(q.p.x - p.x, q.p.y - p.y) > BADGE_GAP)) picked.push({ ...sp, p });
      }
      o.badgeAt = picked.map((c) => c.p);
      picked.forEach((c, i) => {
        const node = el("button", i === 0 ? "cp-heat-badge cp-heat-badge-top" : "cp-heat-badge", String(c.n));
        node.type = "button";
        node.style.zIndex = "3"; // above hotspot labels
        node.setAttribute("aria-label", `${c.n} reports around here. Zoom in.`);
        node.addEventListener("click", (e) => {
          e.stopPropagation();
          const z = Math.max(m.getZoom() + 2, 15);
          if (reduceMotion()) m.jumpTo({ center: [c.lon, c.lat], zoom: z });
          else m.flyTo({ center: [c.lon, c.lat], zoom: z });
        });
        // Up and to the right of the spot, so the (now small, 50 m) spot itself stays visible under it.
        markers.current.badges.push(new maplibregl.Marker({ element: node, anchor: "bottom-left", offset: [6, -6] }).setLngLat([c.lon, c.lat]).addTo(m));
      });
    }
    if (o.labels && st !== "wards")
      for (const g of hotspotLabels(o.hotspots, (ll) => m.project(ll))) {
        const node = el("span", "cp-hotspot-label", g.text);
        node.style.zIndex = "2";
        // Above the spot; below it instead when a number badge sits there, so neither covers the other.
        const clash = o.badgeAt.some((b) => Math.abs(b.x - g.p.x) < 120 && g.p.y - b.y < 80 && b.y - g.p.y < 20);
        const mk = new maplibregl.Marker({ element: node, anchor: clash ? "top" : "bottom", offset: [0, clash ? 18 : -26] }).setLngLat([g.lon, g.lat]).addTo(m);
        // A label, not a control: MapLibre makes markers focusable buttons named "Map marker" by default.
        node.removeAttribute("tabindex");
        node.setAttribute("role", "note");
        node.setAttribute("aria-label", g.text);
        markers.current.hotspots.push(mk);
      }
  }

  function drawClusters() {
    const m = map.current;
    const store = markers.current.clusters;
    const show = latest.current.mode !== "3d" && latest.current.layers.clusters;
    const seen = new Set();
    if (show && m.getSource("reports")) {
      for (const f of m.querySourceFeatures("reports")) {
        if (!f.properties.cluster) continue;
        const id = f.properties.cluster_id;
        if (seen.has(id)) continue;
        seen.add(id);
        if (!store.has(id)) {
          const node = el("button", "cp-cluster", String(f.properties.point_count));
          node.setAttribute("aria-label", `${f.properties.point_count} reports. Zoom in.`);
          node.onclick = async () => {
            const zoom = await m.getSource("reports").getClusterExpansionZoom(id);
            m.easeTo({ center: f.geometry.coordinates, zoom, duration: reduceMotion() ? 0 : 400 });
          };
          store.set(id, new maplibregl.Marker({ element: node }).setLngLat(f.geometry.coordinates).addTo(m));
        }
      }
    }
    for (const [id, mk] of store) {
      if (!seen.has(id)) {
        mk.remove();
        store.delete(id);
      }
    }
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const has = await tilesAvailable();
      if (cancelled) return;
      setTiles(has);
      if (has && !protocolAdded) {
        maplibregl.addProtocol("pmtiles", new Protocol().tile);
        protocolAdded = true;
      }
      try {
        const m = new maplibregl.Map({
          container: box.current, style: baseStyle(has), center: [90.47, 23.72], zoom: 10.5,
          attributionControl: false, fadeDuration: reduceMotion() ? 0 : 300, dragRotate: true,
        });
        m.on("load", () => {
          // Scale bar, so the size of a heat spot (50 m) can be read off the map.
          m.addControl(new maplibregl.ScaleControl({ maxWidth: 90, unit: "metric" }), "bottom-right");
          m.addSource("reports", { type: "geojson", data: EMPTY, cluster: true, clusterRadius: 48, clusterMaxZoom: 15 });
          m.addSource("reports-flat", { type: "geojson", data: EMPTY });
          m.addSource("grid", { type: "geojson", data: EMPTY });
          m.addSource("hotspots", { type: "geojson", data: EMPTY });
          m.addSource("wards", { type: "geojson", data: EMPTY });
          m.addSource("zones", { type: "geojson", data: EMPTY });
          const dark = document.documentElement.dataset.theme === "dark";
          // Stage 1, wards: filled by report count, fading out as the hot zones fade in. A ward with no reports keeps
          // only its outline. Outlines stay at every zoom (dashed: no mapped boundary, the ward's fallback circle).
          m.addLayer({
            id: "ward-fill", type: "fill", source: "wards", maxzoom: 14,
            paint: {
              "fill-color": ["case", ["==", ["get", "count"], 0], "rgba(0,0,0,0)", rampColor],
              "fill-opacity": ["interpolate", ["linear"], ["zoom"], 12.9, 0.62, 13.9, 0],
            },
          });
          const wardLine = { "line-color": dark ? GG.line : GG.primary, "line-opacity": dark ? 0.5 : 0.6, "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1, 15, 1.8] };
          m.addLayer({ id: "ward-line", type: "line", source: "wards", filter: ["!=", ["get", "approximate"], true], paint: wardLine });
          m.addLayer({ id: "ward-line-approx", type: "line", source: "wards", filter: ["==", ["get", "approximate"], true], paint: { ...wardLine, "line-dasharray": [2, 1.5] } });
          // Stage 2, hot zones: nested soft areas, one per density level. Each level is drawn see-through on top of the
          // one below, so the colour deepens towards the core, with a thin edge in the level's own colour.
          const zoneFade = (v) => ["interpolate", ["linear"], ["zoom"], 12.9, 0, 13.9, v, 15.3, v, 16, 0];
          m.addLayer({ id: "zone-fill", type: "fill", source: "zones", minzoom: 12.8, maxzoom: 16.05, paint: { "fill-color": rampColor, "fill-opacity": zoneFade(0.42) } });
          m.addLayer({ id: "zone-line", type: "line", source: "zones", minzoom: 12.8, maxzoom: 16.05, paint: { "line-color": rampColor, "line-width": 1.2, "line-opacity": zoneFade(0.85) } });
          // Stage 3, exact spots.
          m.addLayer({
            id: "heat", type: "heatmap", source: "reports-flat", minzoom: 15.2,
            paint: {
              "heatmap-radius": spotRadius(10),
              // Fixed strength: one report alone shows amber, a few in the same ~50 m turn red.
              "heatmap-intensity": 2.2, "heatmap-weight": 1,
              "heatmap-opacity": ["interpolate", ["linear"], ["zoom"], 15.3, 0, 16, 0.92],
              "heatmap-color": heatColor,
            },
          });
          // An invisible 44 px tap target on each report at the closest stage: tapping a glow opens that report.
          m.addLayer({ id: "spot-hit", type: "circle", source: "reports-flat", minzoom: 15.5, paint: { "circle-radius": 22, "circle-opacity": 0, "circle-stroke-width": 0 } });
          m.addLayer({ id: "hot-fill", type: "fill", source: "hotspots", paint: { "fill-color": GG.amber, "fill-opacity": 0.06 } });
          m.addLayer({ id: "hot-line", type: "line", source: "hotspots", paint: { "line-color": GG.amber, "line-width": 2.5, "line-dasharray": [2, 1.5] } });
          m.addLayer({
            id: "points", type: "circle", source: "reports", filter: ["!", ["has", "point_count"]],
            paint: {
              "circle-color": ["case", ["get", "approximate"], "rgba(53,117,117,0.35)", ["get", "results_visible"], GG.ink, GG.mid],
              "circle-radius": ["case", ["get", "approximate"], 6, 8], "circle-stroke-color": "#ffffff", "circle-stroke-width": 2,
            },
          });
          m.addSource("reports-plain", { type: "geojson", data: EMPTY });
          m.addLayer({
            id: "points-plain", type: "circle", source: "reports-plain", layout: { visibility: "none" },
            paint: {
              "circle-color": ["case", ["get", "approximate"], "rgba(53,117,117,0.35)", ["get", "results_visible"], GG.ink, GG.mid],
              "circle-radius": ["case", ["get", "approximate"], 6, 8], "circle-stroke-color": "#ffffff", "circle-stroke-width": 2,
            },
          });
          m.addLayer({
            id: "grid3d", type: "fill-extrusion", source: "grid", layout: { visibility: "none" },
            paint: {
              "fill-extrusion-color": ["step", ["get", "count"], COLUMN_STEPS[0][1], 3, COLUMN_STEPS[1][1], 5, COLUMN_STEPS[2][1], 8, COLUMN_STEPS[3][1], 11, COLUMN_STEPS[4][1]],
              "fill-extrusion-height": ["*", ["get", "count"], 70], "fill-extrusion-opacity": 0.92,
            },
          });

          const openPoint = (e) => {
            const p = e.features[0].properties;
            if (p.approximate || !p.id || p.id === "null") return; // nothing to open without an id
            latest.current.onOpenReport?.(p.id);
          };
          m.on("click", "points", openPoint);
          m.on("click", "points-plain", openPoint);
          m.on("click", "spot-hit", (e) => !m.queryRenderedFeatures(e.point, { layers: ["points", "points-plain"] }).length && openPoint(e));
          m.on("click", "ward-fill", (e) => m.getZoom() < Z_WARDS_END && zoomToWard(e.features[0].geometry));
          // Hot zone and 3D column counts: on hover with a mouse, on tap with a finger; a tap on empty map closes it.
          // A zone's count is worked out now, for that zone only (countInZone), from its full shape.
          const tipFor = (f, e) => {
            if (f.layer.id === "grid3d") {
              const n = f.properties.count;
              return { x: e.point.x, y: e.point.y, title: `${n} credible ${n === 1 ? "report" : "reports"}`, sub: latest.current.gridLabel || "One 250 m square" };
            }
            const zone = shown.current.zones?.features[f.id];
            const n = zone ? countInZone(zone, shown.current.feats) : 0;
            return { x: e.point.x, y: e.point.y, title: `${n} ${n === 1 ? "report" : "reports"}`, sub: "In this zone" };
          };
          const TIP_LAYERS = ["grid3d", "zone-fill"];
          const showTip = (e) => {
            const z = m.getZoom();
            const f = e.features[0];
            if (f.layer.id === "zone-fill" && (z < 13.4 || z > 15.6)) return setTip(null); // only while zones are clearly shown
            setTip(tipFor(f, e));
          };
          TIP_LAYERS.forEach((id) => {
            m.on("mousemove", id, showTip);
            m.on("mouseleave", id, () => setTip(null));
          });
          m.on("click", (e) => {
            const f = m.queryRenderedFeatures(e.point, { layers: TIP_LAYERS.filter((id) => m.getLayer(id) && m.getLayoutProperty(id, "visibility") !== "none") })[0];
            if (f) showTip({ ...e, features: [f] });
            else setTip(null);
          });
          m.on("movestart", () => setTip(null));
          ["points", "points-plain", "grid3d", "spot-hit", "ward-fill", "zone-fill"].forEach((id) => {
            m.on("mouseenter", id, () => (m.getCanvas().style.cursor = "pointer"));
            m.on("mouseleave", id, () => (m.getCanvas().style.cursor = ""));
          });
          m.on("render", () => loaded.current && drawClusters());
          m.on("zoomend", () => loaded.current && drawOverlays());
          loaded.current = true;
          m.fire("cp:data");
          if (!cancelled) setReady(true);
        });
        m.on("webglcontextlost", () => onFallback?.());
        m.on("error", (e) => console.warn("map:", e?.error?.message || e));
        map.current = m;
      } catch (err) {
        setFailed(err?.message || "WebGL is not available");
        onFallback?.();
      }
    })();
    return () => {
      cancelled = true;
      markers.current.clusters.forEach((mk) => mk.remove());
      markers.current.clusters.clear();
      markers.current.hotspots.forEach((mk) => mk.remove());
      markers.current.badges.forEach((mk) => mk.remove());
      markers.current.wards.forEach((mk) => mk.remove());
      map.current?.remove();
      map.current = null;
      loaded.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Data and display updates.
  useEffect(() => {
    const m = map.current;
    if (!m) return undefined;
    const apply = () => {
      if (!loaded.current) return;
      const feats = (points?.features || []).filter((f) => !until || new Date(f.properties.submitted_at).getTime() <= until);
      const fc = { type: "FeatureCollection", features: feats };
      m.getSource("reports")?.setData(fc);
      m.getSource("reports-flat")?.setData(fc);
      m.getSource("grid")?.setData(grid || EMPTY);
      const counted = wardCounts(wards, feats, weightSeverity);
      m.getSource("wards")?.setData(counted);
      const zones = hotZones(feats, weightSeverity);
      shown.current = { feats, zones };
      m.getSource("zones")?.setData(zones);
      const hulls = (hotspots || []).filter((h) => h.hull).map((h) => ({ type: "Feature", geometry: h.hull, properties: { score: h.score } }));
      m.getSource("hotspots")?.setData({ type: "FeatureCollection", features: hulls });
      if (!fitted.current && feats.length) {
        fitTo(feats, false);
        fitted.current = true;
      }
      const is3d = mode === "3d";
      const vis = (on) => (on ? "visible" : "none");
      m.setLayoutProperty("grid3d", "visibility", vis(is3d));
      const intensity = !is3d && layers.heat;
      ["heat", "spot-hit", "ward-fill", "zone-fill", "zone-line"].forEach((id) => m.setLayoutProperty(id, "visibility", vis(intensity)));
      ["ward-line", "ward-line-approx"].forEach((id) => m.setLayoutProperty(id, "visibility", vis(!is3d)));
      m.setLayoutProperty("points", "visibility", vis(!is3d && layers.clusters)); // single points between clusters
      m.setLayoutProperty("hot-fill", "visibility", vis(!is3d && layers.hotspots));
      m.setLayoutProperty("hot-line", "visibility", vis(!is3d && layers.hotspots));
      m.setPaintProperty("heat", "heatmap-weight", weightSeverity ? ["get", "severity"] : 1);
      // Markers without clusters: every report on its own, from an un-clustered source.
      ensureFlatPoints(m, !is3d && layers.markers && !layers.clusters, fc);
      const { spots } = busyPlaces(feats);
      // Number badges (heat view only; with clusters on, the cluster circles already count) and hotspot labels.
      const busyWards = counted.features.filter((w) => w.properties.count > 0).sort((a, b) => b.properties.count - a.properties.count);
      overlay.current = { spots, wards: busyWards, wardLabels: intensity, hotspots: hotspots || [], badges: intensity && !layers.clusters, labels: !is3d && layers.hotspots };
      drawOverlays();
      const cam = is3d ? CAMERA_3D : { pitch: 0, bearing: 0 };
      if (reduceMotion()) m.jumpTo(cam);
      else m.easeTo({ ...cam, duration: 700 });
      drawClusters();
    };
    if (loaded.current) apply();
    else m.once("cp:data", apply);
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, wards, grid, hotspots, mode, layers, weightSeverity, until, ready]);

  useEffect(() => {
    if (!focus || !map.current) return;
    const go = () => (reduceMotion() ? map.current.jumpTo({ center: [focus.lon, focus.lat], zoom: focus.zoom || 15 }) : map.current.flyTo({ center: [focus.lon, focus.lat], zoom: focus.zoom || 15 }));
    if (loaded.current) go();
    else map.current.once("cp:data", go);
  }, [focus, ready]);

  if (failed) return null;
  return (
    <div className="relative size-full">
      <div ref={box} className="size-full" role="region" aria-label="Map of reports" />
      {tip && (
        <div className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-[120%] rounded-xl bg-inverse px-3.5 py-2.5 text-on-inverse shadow-3" style={{ left: tip.x, top: tip.y }}>
          <p className="num fs-16 font-extrabold">{tip.title}</p>
          <p className="fs-13 text-on-inverse/85">{tip.sub}</p>
        </div>
      )}
      {tiles === false && <p className="absolute left-1/2 top-3 -translate-x-1/2 rounded-full bg-surface/95 px-3 py-1 text-xs font-semibold shadow-1">Base map not installed (docs/MAPS.md)</p>}
      <p className="absolute bottom-3 right-3 rounded-md bg-surface/90 px-2 py-0.5 text-xs text-primary">© OpenStreetMap contributors</p>
    </div>
  );
});

// "Markers" without "Clusters": every report on its own, from an un-clustered source.
function ensureFlatPoints(m, on, fc) {
  m.getSource("reports-plain")?.setData(on ? fc : EMPTY);
  m.setLayoutProperty("points-plain", "visibility", on ? "visible" : "none");
}

export default MapView;
