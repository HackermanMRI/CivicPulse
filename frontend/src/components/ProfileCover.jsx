// Profile cover (design: docs/superpowers/specs/2026-11-29-profile-redesign-design.md). The user chose the
// "Horizon glow" look on 30 Nov 2026 (option 4 of 6, keeping the rickshaw): the old cover's shade (the module colour
// fading darker, with its glow), one dark city silhouette against a soft glow of the module's accent colour, warm
// windows, rooftop water tanks, report pings, a rickshaw on the street and the CityPulse heartbeat across the roofs.
// Night (dark mode) is the same hue, deeper, with a moon and stars. No multicolour buildings (user, 30 Nov).
// Generated, never uploaded, so there is nothing to moderate. "CityPulse" with the module's own name.
//
// Motion rules: only transform, opacity and stroke-dashoffset animate (compositor friendly, no layout); the whole
// scene pauses when it is off screen or the tab is hidden; with reduced motion (OS or in-app) it is one still frame:
// the base styles in index.css (.cp-cover) are that frame, and the keyframes only add movement on top.
import { useEffect, useRef, useState } from "react";
import { useModule } from "./ui.jsx";

// viewBox 800 × 220, anchored bottom-centre ("xMidYMax slice"): a phone shows about x 125–675, so everything
// that matters sits there; the profile photo covers the bottom-left corner.
const GROUND = 204;

// Near buildings, one silhouette colour: x, width, height, water tank?
const NEAR = [
  [0, 58, 70, 1], [56, 46, 92, 0], [100, 64, 62, 1], [162, 40, 98, 0], [200, 70, 78, 1], [268, 52, 96, 1], [318, 62, 84, 0],
  [378, 48, 112, 1], [424, 74, 70, 1], [496, 44, 118, 0], [538, 66, 90, 1], [602, 50, 110, 0], [650, 72, 78, 1],
  [720, 46, 104, 1], [764, 40, 84, 0],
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
// Report pings on rooftops (building index, delay s): clear of the title on a 358 px phone cover, inside the part
// a phone shows.
const PINGS = [
  [8, 0],
  [10, 1.3],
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
          className={flick ? "cp-cover-win" : (r * 3 + c * 5 + i * 7) % 4 === 0 ? "cp-cover-win-on" : "cp-cover-win-off"}
          style={flick ? { animationDelay: `${flick[3]}s`, animationDuration: `${flick[4]}s` } : undefined}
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
  const top = GROUND - h - (NEAR[b][3] ? 12 : 2);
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
          <radialGradient id="cp-cover-corner">
            <stop offset="0" className="cp-cover-corner-core" />
            <stop offset="1" className="cp-cover-glow-edge" />
          </radialGradient>
          <radialGradient id="cp-cover-horizon">
            <stop offset="0" className="cp-cover-horizon-core" />
            <stop offset="0.45" className="cp-cover-horizon-mid" />
            <stop offset="1" className="cp-cover-glow-edge" />
          </radialGradient>
          <radialGradient id="cp-cover-halo">
            <stop offset="0" className="cp-cover-halo-core" />
            <stop offset="1" className="cp-cover-halo-edge" />
          </radialGradient>
        </defs>
        <rect width="800" height="220" fill="url(#cp-cover-sky)" />
        {/* the old cover's glow in the top corner, a soft light patch bottom-left (day only), and the horizon glow
            behind the city: sunset in light mode, city lights in dark mode */}
        <circle cx="740" cy="0" r="230" fill="url(#cp-cover-corner)" />
        <circle className="cp-cover-daylight" cx="90" cy="230" r="150" />
        <circle className="cp-cover-horizon" cx="540" cy="175" r="230" fill="url(#cp-cover-horizon)" />
        {/* moon and stars, dark mode only; no stars behind the title */}
        <g className="cp-cover-moon">
          <circle cx="640" cy="40" r="30" fill="url(#cp-cover-halo)" />
          <circle cx="640" cy="40" r="13" className="cp-cover-moon-disc" />
        </g>
        <g className="cp-cover-stars">
          {[[392, 22, 0], [448, 48, 0.6], [520, 18, 1.7], [596, 64, 1.2], [700, 34, 2.6], [742, 70, 0.9], [776, 22, 2.1], [470, 12, 1.4]].map(([x, y, d], i) => (
            <circle key={x} cx={x} cy={y} r={i % 3 ? 1.2 : 1.7} style={{ animationDelay: `${d}s` }} />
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
        {/* the city: one dark silhouette with rooftop water tanks, then its warm windows */}
        <g className="cp-cover-near">
          {NEAR.map(([x, w, h, tank]) => (
            <g key={x}>
              <rect x={x} y={GROUND - h} width={w} height={h} />
              {tank ? (
                <>
                  <rect x={x + w - 22} y={GROUND - h - 11} width="13" height="8" rx="1.5" />
                  <rect x={x + w - 20} y={GROUND - h - 3} width="2" height="3" />
                  <rect x={x + w - 12} y={GROUND - h - 3} width="2" height="3" />
                </>
              ) : null}
            </g>
          ))}
        </g>
        <g className="cp-cover-windows">
          {NEAR.map((b, i) => (
            <g key={b[0]}>{windowsOf(b, i)}</g>
          ))}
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
