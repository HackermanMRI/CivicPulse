// Map buttons and the 3D colour steps, kept apart from MapView so pages don't load MapLibre to draw them.
// Every map move has a button (B15): zoom, fit, rotate, tilt and reset; dragging is never required.
import { Icon } from "./icons.jsx";
import { Tip, cx } from "./ui.jsx";

// Heat colours, like a traffic map: quiet areas stay a faint green, busier ones glow yellow and amber, and the
// worst burn red. Shared with the legend (Dashboard.jsx) from here, so the dashboard chunk
// doesn't pull in the map library.
export const HEAT_STOPS = [
  [0, "rgba(99,153,34,0)"],
  [0.12, "rgba(151,196,89,0.38)"],
  [0.35, "rgba(239,201,39,0.58)"],
  [0.55, "rgba(239,159,39,0.74)"],
  [0.78, "rgba(226,75,74,0.86)"],
  [1, "rgba(163,45,45,0.95)"],
];
// The same colours without transparency, for filled shapes (wards, hexagons) and the legend's colour bar. Shapes
// fade with their layer's opacity instead, so a ramp position looks the same at every zoom stage.
export const RAMP_STOPS = HEAT_STOPS.slice(1).map(([at, c]) => [at, c.replace(/[\d.]+\)$/, "1)")]);
// The colour at ramp position t (0..1), for HTML labels that must match the map.
export function rampAt(t) {
  const stops = RAMP_STOPS.map(([at, c]) => [at, c.match(/[\d.]+/g).slice(0, 3).map(Number)]);
  if (t <= stops[0][0]) return `rgb(${stops[0][1].join(",")})`;
  for (let i = 1; i < stops.length; i++) {
    const [a, ca] = stops[i - 1];
    const [b, cb] = stops[i];
    if (t <= b) return `rgb(${ca.map((v, k) => Math.round(v + ((cb[k] - v) * (t - a)) / (b - a))).join(",")})`;
  }
  return `rgb(${stops[stops.length - 1][1].join(",")})`;
}
export const COLUMN_STEPS = [
  [1, "#bee1e1"],
  [3, "#86c8c8"],
  [5, "#4fa3a3"],
  [8, "#357575"],
  [11, "#1c3d3d"],
];

export function MapControls({ mode, api: ctl }) {
  const btn = "grid size-11 place-items-center border-b border-line/70 text-ink last:border-b-0 hover:bg-soft/40";
  const items =
    mode === "3d"
      ? [
          ["plus", "Zoom in", () => ctl.current?.zoomIn()],
          ["minus", "Zoom out", () => ctl.current?.zoomOut()],
          ["rotateLeft", "Rotate left", () => ctl.current?.rotate(-30)],
          ["rotateRight", "Rotate right", () => ctl.current?.rotate(30)],
          ["chevronUp", "Tilt up", () => ctl.current?.tilt(10)],
          ["chevronDown", "Tilt down", () => ctl.current?.tilt(-10)],
        ]
      : [
          ["plus", "Zoom in", () => ctl.current?.zoomIn()],
          ["minus", "Zoom out", () => ctl.current?.zoomOut()],
          ["move", "Show all reports", () => ctl.current?.fitAll()],
        ];
  return (
    <div className="absolute right-4 top-4 z-10 flex flex-col overflow-hidden rounded-xl border border-line/80 bg-surface shadow-1">
      {items.map(([icon, label, fn]) => (
        <Tip key={label} label={label}>
          <button className={btn} onClick={fn} aria-label={label}>
            <Icon name={icon} className="size-5" strokeWidth={2.2} />
          </button>
        </Tip>
      ))}
      {mode === "3d" && (
        <button className={cx(btn, "h-11 w-11 fs-13 font-bold")} onClick={() => ctl.current?.reset()}>
          Reset
        </button>
      )}
    </div>
  );
}

