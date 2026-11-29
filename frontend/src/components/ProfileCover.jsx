// Profile cover (design: docs/superpowers/specs/2026-11-29-profile-redesign-design.md, user chose option A,
// "skyline pulse", 29 Nov 2026). Generated, never uploaded, so there is nothing to moderate. The same scene for every
// profile in a module: "CityPulse" with the module's own name, a city at dusk (night in dark mode) with colourful
// buildings, rooftop water tanks, flickering windows, report pings, a rickshaw, and the CityPulse heartbeat running
// across the roofs.
//
// Motion rules: only transform, opacity and stroke-dashoffset animate (compositor friendly, no layout); the whole
// scene pauses when it is off screen or the tab is hidden; with reduced motion (OS or in-app) it is one still frame:
// the base styles in index.css (.cp-cover) are that frame, and the keyframes only add movement on top.
import { useEffect, useRef, useState } from "react";
import { useModule } from "./ui.jsx";

// viewBox 800 × 220, anchored bottom-centre ("xMidYMax slice"): a phone shows about x 125–675, so everything
// that matters sits there; the profile photo covers the bottom-left corner.
const GROUND = 204;

// Near buildings: x, width, height, colour (muted, so the white title stays readable), water tank?
const NEAR = [
  [0, 58, 70, "#c9775a", 1], [56, 46, 92, "#d9b45a", 0], [100, 64, 62, "#7fa9c9", 1], [162, 40, 98, "#8cc7a8", 0],
  [200, 70, 78, "#d68fa0", 1], [268, 52, 96, "#d8c3a0", 1], [318, 62, 84, "#9f95c9", 0], [378, 48, 112, "#c9775a", 1],
  [424, 74, 70, "#7fa9c9", 1], [496, 44, 118, "#d9b45a", 0], [538, 66, 90, "#8cc7a8", 1], [602, 50, 110, "#d68fa0", 0],
  [650, 72, 78, "#d8c3a0", 1], [720, 46, 104, "#9f95c9", 1], [764, 40, 84, "#c9775a", 0],
];
// Far skyline, drawn twice side by side (0–800 and 800–1600) so the slow drift loops without a seam.
const FAR = [
  [0, 40, 150], [44, 30, 176], [78, 52, 138], [134, 26, 190], [164, 48, 158], [216, 34, 182], [254, 60, 146],
  [318, 30, 196], [352, 46, 160], [402, 38, 186], [444, 58, 150], [506, 28, 200], [538, 50, 166], [592, 36, 188],
  [632, 56, 152], [692, 30, 180], [726, 44, 160], [774, 26, 186],
];
// Windows that flicker (building index, column, row, delay s, duration s). The rest stay softly lit.
const FLICKER = [
  [1, 0, 1, 0.2, 3.4], [3, 1, 2, 1.1, 4.2], [5, 0, 0, 2.3, 3.8], [5, 1, 3, 0.6, 5], [7, 1, 1, 1.7, 3.6],
  [9, 0, 2, 0.9, 4.6], [9, 1, 4, 2.8, 3.9], [11, 0, 1, 1.4, 4.4], [11, 1, 3, 3.1, 3.5], [13, 0, 2, 0.4, 4.1],
];
// Report pings on rooftops (building index, delay s): right of the title, inside the part a phone shows.
const PINGS = [
  [7, 0],
  [9, 1.3],
  [11, 2.6],
];
// The heartbeat: flat over the roofs, a full beat right of the title and a small echo after it. Its peak stays
// below y 66, the top a wide desktop cover still shows.
const BEAT = "M0 104 H422 L438 104 L452 68 L468 152 L480 86 L492 104 H592 L602 104 L610 90 L620 124 L626 104 H800";

function windowsOf(b, i) {
  const [x, w, h] = b;
  const cols = w > 55 ? 3 : 2;
  const rows = Math.max(2, Math.floor((h - 22) / 18));
  const gap = (w - cols * 7) / (cols + 1);
  const out = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const flick = FLICKER.find(([bi, fc, fr]) => bi === i && fc === c && fr === r);
      out.push(
        <rect
          key={`${r}-${c}`}
          className={flick ? "cp-cover-win" : undefined}
          style={flick ? { animationDelay: `${flick[3]}s`, animationDuration: `${flick[4]}s` } : { opacity: (r + c + i) % 3 === 0 ? 0.85 : 0.32 }}
          x={x + gap + c * (7 + gap)}
          y={GROUND - h + 14 + r * 18}
          width="7"
          height="8"
          rx="1"
        />,
      );
    }
  return out;
}

function Ping({ b, delay, kind }) {
  const [x, w, h] = NEAR[b];
  const cx = x + w / 2;
  const top = GROUND - h - (NEAR[b][4] ? 12 : 2);
  return (
    <g style={{ animationDelay: `${delay}s` }}>
      <circle className="cp-cover-ripple" cx={cx} cy={top - 12} r="9" style={{ animationDelay: `${delay}s` }} />
      <g className="cp-cover-bob" style={{ animationDelay: `${delay}s` }}>
        {kind === "pp" ? (
          // a price tag with the taka sign
          <g transform={`translate(${cx - 12} ${top - 26})`}>
            <path d="M3 2h13l7 9-7 9H3a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3Z" className="cp-cover-pin" />
            <text x="9" y="15.5" textAnchor="middle" className="cp-cover-taka">
              ৳
            </text>
          </g>
        ) : (
          // a map pin
          <g transform={`translate(${cx - 9} ${top - 30})`}>
            <path d="M9 0a9 9 0 0 1 9 9c0 6.5-9 15-9 15S0 15.5 0 9a9 9 0 0 1 9-9Z" className="cp-cover-pin" />
            <circle cx="9" cy="9" r="3.4" className="cp-cover-pin-dot" />
          </g>
        )}
      </g>
    </g>
  );
}

export function ProfileCover() {
  const module = useModule();
  const ref = useRef(null);
  const [paused, setPaused] = useState(false);

  // Stop every animation while the cover is off screen or the tab is in the background.
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let visible = true;
    const update = () => setPaused(!visible || document.hidden);
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      update();
    });
    io.observe(el);
    document.addEventListener("visibilitychange", update);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  const name = module === "pp" ? "Price Patrol" : "Green Guard";
  return (
    <div ref={ref} className="cp-cover relative h-36 overflow-hidden rounded-[28px] md:h-48" data-paused={paused || undefined} aria-hidden>
      <svg viewBox="0 0 800 220" preserveAspectRatio="xMidYMax slice" className="absolute inset-0 size-full">
        <defs>
          <linearGradient id="cp-cover-sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" className="cp-cover-sky-top" />
            <stop offset="1" className="cp-cover-sky-bottom" />
          </linearGradient>
          <radialGradient id="cp-cover-sun">
            <stop offset="0" className="cp-cover-sun-core" />
            <stop offset="1" className="cp-cover-sun-edge" />
          </radialGradient>
        </defs>
        <rect width="800" height="220" fill="url(#cp-cover-sky)" />
        {/* dusk sun (light) or moon and stars (dark): only one shows, by theme; no stars behind the title */}
        <circle className="cp-cover-sun" cx="560" cy="132" r="64" fill="url(#cp-cover-sun)" />
        <circle className="cp-cover-moon" cx="612" cy="44" r="15" />
        <g className="cp-cover-stars">
          {[[392, 22, 0], [448, 48, 0.6], [520, 18, 1.7], [596, 64, 1.2], [700, 34, 2.6], [742, 70, 0.9], [776, 22, 2.1]].map(([x, y, d]) => (
            <circle key={x} cx={x} cy={y} r="1.4" style={{ animationDelay: `${d}s` }} />
          ))}
        </g>
        {/* far towers, drifting very slowly for depth */}
        <g className="cp-cover-far">
          {[0, 800].map((off) => (
            <g key={off}>
              {FAR.map(([x, w, top]) => (
                <rect key={x} x={x + off} y={top} width={w} height={GROUND - top} />
              ))}
            </g>
          ))}
        </g>
        {/* near buildings: colourful, with water tanks and windows */}
        <g className="cp-cover-near">
          {NEAR.map((b, i) => {
            const [x, w, h, color, tank] = b;
            return (
              <g key={x}>
                <rect x={x} y={GROUND - h} width={w} height={h} fill={color} />
                <rect x={x} y={GROUND - h} width={w} height="4" className="cp-cover-ledge" />
                {tank ? (
                  <g className="cp-cover-tank">
                    <rect x={x + w - 22} y={GROUND - h - 11} width="13" height="8" rx="1.5" />
                    <rect x={x + w - 20} y={GROUND - h - 3} width="2" height="3" />
                    <rect x={x + w - 12} y={GROUND - h - 3} width="2" height="3" />
                  </g>
                ) : null}
                <g className="cp-cover-windows">{windowsOf(b, i)}</g>
              </g>
            );
          })}
        </g>
        {/* street, its centre line and the rickshaw */}
        <rect y={GROUND} width="800" height={220 - GROUND} className="cp-cover-street" />
        <path d={`M0 ${GROUND + 8} H800`} className="cp-cover-lane" />
        <g className="cp-cover-rickshaw">
          <g transform={`translate(0 ${GROUND - 4})`}>
            <path d="M6 -14 Q14 -26 26 -14 Z" className="cp-cover-hood" />
            <rect x="6" y="-14" width="22" height="7" rx="2" className="cp-cover-seat" />
            <path d="M28 -9 L40 -9 L44 -3" className="cp-cover-frame" />
            <circle cx="10" cy="2" r="5.5" className="cp-cover-wheel" />
            <circle cx="40" cy="2" r="4.5" className="cp-cover-wheel" />
          </g>
        </g>
        {/* the CityPulse heartbeat across the roofs: a soft glow under a bright line */}
        <path d={BEAT} pathLength="1" className="cp-cover-beat-glow" />
        <path d={BEAT} pathLength="1" className="cp-cover-beat" />
        {PINGS.map(([b, d]) => (
          <Ping key={b} b={b} delay={d} kind={module} />
        ))}
      </svg>
      <div className="absolute left-5 top-4 md:left-6 md:top-5">
        <p className="cp-cover-title wide fsd-30 font-extrabold leading-none text-white md:fsd-34">CityPulse</p>
        <p className="cp-cover-title mt-1 fs-14 font-bold text-white/90">{name}</p>
      </div>
    </div>
  );
}
