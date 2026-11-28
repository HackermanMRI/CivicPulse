// Green Guard dashboard (boards: Dashboard 2D, Dashboard 3D; W7, B4, B6, X1): filter bar, KPIs, the map with
// layers / 2D-3D / time-lapse, hotspots, emerging issues, categories, reports per day and the ward comparison.
import { Suspense, lazy, useEffect, useId, useMemo, useRef, useState } from "react";
import { DayBars, HBars } from "../components/charts.jsx";
import { Icon } from "../components/icons.jsx";
import { COLUMN_STEPS, MapControls, RAMP_STOPS } from "../components/MapControls.jsx";
import { ReportDialog } from "../components/Report.jsx";
import { Shell } from "../components/Shell.jsx";
import { Checkbox, ErrorState, Segmented, Select, Skeleton, cx } from "../components/ui.jsx";
import { api } from "../lib/api.js";
import { fmtDate, fmtShort, fmtTime } from "../lib/format.js";
import { getPosition } from "../lib/geo.js";
import { useRoute } from "../lib/router.jsx";
import { useApp, useData } from "../lib/store.jsx";
import { useAppearance } from "../lib/theme.jsx";

const MapView = lazy(() => import("../components/MapView.jsx"));

const STATUS_OPTIONS = [
  ["credible", "Credible and highly credible"],
  ["all", "All statuses"],
  ["strongly_supported", "Highly credible"],
  ["supported", "Credible"],
  ["uncertain", "Needs more verification"],
  ["not_supported", "Low credibility"],
];
const DEFAULTS = { period: "30", category: "", status: "credible", ward: "", showResolved: false };
const DAY = 86400000;

function dhakaYearStart() {
  const y = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric" }).format(new Date());
  return `${y}-01-01`;
}

// On phones the numbers are compact tiles in a sideways strip under the map; from md up, the full row as before.
// Phones: all five numbers at once in a compact 3-column grid (Top category spans two). md and up: the full row.
function Kpi({ label, value, sub, first, wide }) {
  return (
    <div className={cx("min-w-0 rounded-xl border border-hair bg-surface px-2.5 py-2 md:rounded-none md:border-0 md:bg-transparent md:px-4 md:py-4", wide && "col-span-2 md:col-span-1", !first && "md:border-l md:border-line")}>
      <p className="truncate fs-12 font-semibold text-primary md:text-sm">{label}</p>
      <p className="num truncate fs-22 font-extrabold leading-tight md:mt-1 md:fsd-34 md:leading-10">{value ?? "—"}</p>
      {sub && <p className="truncate fs-12 text-primary md:text-sm">{sub}</p>}
    </div>
  );
}

// Phones: the map's buttons float on the map (as in Google Maps) instead of taking a row above it.
// Layers opens a small menu with the same switches as the desktop toolbar.
const LAYER_NAMES = [
  ["heat", "Heatmap"],
  ["hotspots", "Hotspots"],
  ["clusters", "Clusters"],
  ["markers", "Markers"],
];
function MapPhoneControls({ mode, setMode, layers, setLayers, weight, setWeight, onNearMe }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => !box.current?.contains(e.target) && setOpen(false);
    const esc = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  const on = LAYER_NAMES.filter(([k]) => layers[k]).length;
  const chip = "press hit relative inline-flex h-[34px] items-center gap-1.5 rounded-lg border border-line/80 bg-surface px-2.5 fs-13 font-bold shadow-1";
  return (
    <div ref={box} className="absolute left-3 top-3 z-10 flex items-start gap-1.5 md:hidden">
      {mode === "2d" && (
        <div className="relative">
          <button type="button" className={chip} aria-expanded={open} aria-controls="map-layers" onClick={() => setOpen((o) => !o)}>
            <Icon name="map" className="size-4" />
            Layers
            <span className="num grid size-[18px] place-items-center rounded-full bg-primary fs-12 text-on-primary">{on}</span>
          </button>
          {open && (
            <div id="map-layers" className="cp-legend-in absolute left-0 top-full mt-1.5 w-52 rounded-xl border border-line/80 bg-surface p-1.5 shadow-2">
              {LAYER_NAMES.map(([k, name]) => (
                <label key={k} className="flex min-h-11 items-center gap-2.5 rounded-lg px-2 fs-14 font-semibold hover:bg-soft/40">
                  <input type="checkbox" className="size-[18px] accent-[var(--primary)]" checked={layers[k]} onChange={() => setLayers({ ...layers, [k]: !layers[k] })} />
                  {name}
                </label>
              ))}
              <div className="my-1 border-t border-hair" />
              <label className="flex min-h-11 items-center gap-2.5 rounded-lg px-2 fs-14 font-semibold hover:bg-soft/40">
                <input type="checkbox" className="size-[18px] accent-[var(--primary)]" checked={weight} onChange={() => setWeight(!weight)} />
                Weight by severity
              </label>
            </div>
          )}
        </div>
      )}
      <Segmented
        compact
        dark
        label="Map view"
        value={mode}
        onChange={setMode}
        className="shadow-1"
        options={[
          { value: "2d", label: "2D" },
          { value: "3d", label: "3D" },
        ]}
      />
      {mode === "2d" && (
        <button type="button" className={cx(chip, "w-[34px] justify-center px-0")} onClick={onNearMe} aria-label="Near me">
          <Icon name="locate" className="size-4" />
        </button>
      )}
    </div>
  );
}

function SideHead({ children }) {
  return <h2 className="display border-t-2 border-ink/85 pt-3 text-lg">{children}</h2>;
}

function LayerChip({ on, onClick, children }) {
  return (
    <button onClick={onClick} aria-pressed={on} className={cx("min-h-11 rounded-full border-[1.5px] px-4 fs-15 font-bold", on ? "border-primary bg-primary text-on-primary" : "border-line bg-surface text-ink")}>
      {children}
    </button>
  );
}

export default function Dashboard() {
  const mapTheme = useAppearance().resolved.theme; // a new map (night or day palette) when the theme changes
  const { live } = useApp();
  const { query } = useRoute();
  const [f, setF] = useState(DEFAULTS);
  const [mode, setMode] = useState("2d");
  const [filtersOpen, setFiltersOpen] = useState(false); // phones: the Filters panel
  // The heat map is what you see first (busiest places glow red, with number badges); clusters are one tap away.
  const [layers, setLayers] = useState({ markers: false, clusters: false, heat: true, hotspots: true });
  const [weight, setWeight] = useState(false);
  const [until, setUntil] = useState(null);
  const [playing, setPlaying] = useState(false);
  const [focus, setFocus] = useState(() => (query.get("lat") ? { lat: Number(query.get("lat")), lon: Number(query.get("lon")), zoom: 16 } : null));
  const [open, setOpen] = useState(null);
  const [no3d, setNo3d] = useState(false);
  const [liveTag, setLiveTag] = useState(null);
  const [stage, setStage] = useState("wards"); // what the 2D map shows at its current zoom (MapView stageAt)
  const [mapNote, setMapNote] = useState(false);
  const ctl = useRef(null);
  const timer = useRef(null);

  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  const windowQuery = f.period === "year" ? { start: dhakaYearStart() } : { days: Number(f.period) };
  const common = { ...windowQuery, category: f.category || undefined, ward_id: f.ward || undefined };
  const results = { status: f.status, show_resolved: f.showResolved };

  const cats = useData(() => api("/api/categories"), [], "categories");
  const wards = useData(() => api("/api/wards"), [], "wards");
  const key = JSON.stringify(f);
  const summary = useData(() => api("/api/insights/summary", { query: { ...common, ...results } }), [key, live?.id], `dash-summary:${key}`);
  // The map shows every report in the period, whatever its votes: no status or resolved filter, so it never
  // depends on results (X1) and Status changes only the numbers and lists. Its cache key leaves those two out.
  const mapKey = JSON.stringify([f.period, f.category, f.ward]);
  const points = useData(() => api("/api/insights/map", { query: { ...common, status: "all", show_resolved: true } }), [mapKey, live?.id], `dash-map:${mapKey}`);
  const wardShapes = useData(() => api("/api/wards/shapes"), [], "ward-shapes");
  const grid = useData(() => (mode === "3d" ? api("/api/insights/grid", { query: { ...common, show_resolved: f.showResolved } }) : Promise.resolve(null)), [key, mode], `dash-grid:${mode}:${key}`);
  const hotspots = useData(() => api("/api/insights/hotspots"), [], "hotspots");
  const alerts = useData(() => api("/api/insights/alerts", { query: { days: 14 } }), [], "insight-alerts:14");

  // Live ripple + tag for a new report in the user's areas (B6).
  useEffect(() => {
    if (live?.kind !== "new_report_in_ward") return undefined;
    setLiveTag(`New report in ${live.payload?.ward || "your area"} · just now`);
    const t = setTimeout(() => setLiveTag(null), 6000);
    return () => clearTimeout(t);
  }, [live]);

  // Changing Status or Show resolved doesn't change the map, so say so once, on the map, when it happens.
  const firstFilters = useRef(true);
  useEffect(() => {
    if (firstFilters.current) {
      firstFilters.current = false;
      return undefined;
    }
    setMapNote(true);
    const t = setTimeout(() => setMapNote(false), 5000);
    return () => clearTimeout(t);
  }, [f.status, f.showResolved]);

  const range = useMemo(() => {
    const end = Date.now();
    const start = f.period === "year" ? new Date(`${dhakaYearStart()}T00:00:00+06:00`).getTime() : end - Number(f.period) * DAY;
    return { start, end };
  }, [f.period, points.data]); // eslint-disable-line react-hooks/exhaustive-deps

  function togglePlay() {
    if (playing) {
      clearInterval(timer.current);
      setPlaying(false);
      return;
    }
    setPlaying(true);
    let t = range.start + 7 * DAY;
    setUntil(t);
    timer.current = setInterval(() => {
      t += 7 * DAY;
      if (t >= range.end) {
        clearInterval(timer.current);
        setPlaying(false);
        setUntil(null);
      } else setUntil(t);
    }, 900);
  }
  useEffect(() => () => clearInterval(timer.current), []);

  async function nearMe() {
    try {
      const p = await getPosition();
      setFocus({ lat: p.lat, lon: p.lon, zoom: 15, k: Date.now() });
    } catch {
      /* the button stays; the user can use the area list instead */
    }
  }

  const s = summary.data;
  const ward = (wards.data || []).find((w) => String(w.id) === String(f.ward));
  const catName = (cats.data || []).find((c) => c.code === f.category)?.name_en;
  const hs = (hotspots.data || []).filter((h) => !f.category || h.category.code === f.category).slice(0, 3);
  const weekOf = new Date(until ?? range.end);
  const isDefault = JSON.stringify(f) === JSON.stringify(DEFAULTS);
  const activeFilters = [f.category !== DEFAULTS.category, f.status !== DEFAULTS.status, f.ward !== DEFAULTS.ward, f.showResolved !== DEFAULTS.showResolved].filter(Boolean).length;
  const periodLabel = { 7: "last 7 days", 30: "last 30 days", year: "this year" }[f.period];
  const topCats = s ? s.by_category.filter((c) => c.count > 0) : [];
  const catRows = topCats.length > 5 ? [...topCats.slice(0, 4).map((c) => ({ label: c.name_en, value: c.count })), { label: `Other ${topCats.length - 4}`, value: topCats.slice(4).reduce((a, c) => a + c.count, 0) }] : topCats.map((c) => ({ label: c.name_en, value: c.count }));

  return (
    <Shell module="gg" wide>
      {s?.includes_demo_data && (
        <p className="mb-2 flex items-center gap-2 rounded-lg bg-err-soft px-3 py-1.5 fs-12 font-semibold text-err md:mb-4 md:rounded-xl md:px-4 md:py-2.5 md:text-sm">
          <Icon name="info" className="size-4 shrink-0" />
          <span className="md:hidden">Includes synthetic DEMO data, for demonstration only.</span>
          <span className="hidden md:inline">This dashboard includes synthetic DEMO data. It is for demonstration only and never used in research results.</span>
        </p>
      )}

      {/* Filter bar. Phones: title, time window and a Filters button (the other filters fold away so the map comes
          first). md and up: everything in one row as before. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 md:gap-y-3">
        <h1 className="display mr-2 w-full fs-18 leading-tight md:w-auto md:fsd-28 md:leading-9">{ward ? ward.name_en : "All wards"}</h1>
        <Segmented
          compact
          label="Time window"
          value={f.period}
          onChange={(period) => set({ period })}
          options={[
            { value: "7", label: "7 days" },
            { value: "30", label: "30 days" },
            { value: "year", label: "This year" },
          ]}
        />
        <button
          type="button"
          onClick={() => setFiltersOpen((o) => !o)}
          aria-expanded={filtersOpen}
          aria-controls="dash-filters"
          className={cx("press hit relative ml-auto inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-2.5 fs-13 font-bold md:hidden", filtersOpen ? "border-ink bg-inverse text-on-inverse" : "border-line bg-surface")}
        >
          <Icon name="sliders" className="size-4" />
          Filters
          {activeFilters > 0 && <span className="num grid size-5 place-items-center rounded-full bg-primary fs-12 text-on-primary">{activeFilters}</span>}
        </button>
        <div id="dash-filters" className={cx("w-full flex-wrap items-center gap-x-2 gap-y-2 md:contents", filtersOpen ? "flex" : "hidden")}>
        <label className="flex items-center gap-2 fs-15 font-bold">
          Category
          <Select compact className="w-36" value={f.category} onChange={(e) => set({ category: e.target.value })}>
            <option value="">All {cats.data?.length || 7} categories</option>
            {(cats.data || []).map((c) => (
              <option key={c.code} value={c.code}>
                {c.name_en}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex items-center gap-2 fs-15 font-bold">
          Status
          <Select compact className="w-56" value={f.status} onChange={(e) => set({ status: e.target.value })}>
            {STATUS_OPTIONS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex items-center gap-2 fs-15 font-bold">
          Ward
          <Select compact className="w-36" value={f.ward} onChange={(e) => set({ ward: e.target.value })}>
            <option value="">All wards</option>
            {(wards.data || []).map((w) => (
              <option key={w.id} value={w.id}>
                {w.name_en}
              </option>
            ))}
          </Select>
        </label>
        <Checkbox id="resolved" checked={f.showResolved} onChange={(showResolved) => set({ showResolved })} label="Show resolved" />
        <button onClick={() => setF(DEFAULTS)} disabled={isDefault} className="min-h-11 font-bold text-primary underline-offset-4 hover:underline disabled:text-ink/40 disabled:no-underline md:hidden">
          Reset filters
        </button>
        </div>
      </div>
      <button onClick={() => setF(DEFAULTS)} disabled={isDefault} className="mt-2 hidden min-h-11 font-bold text-primary underline-offset-4 hover:underline disabled:text-ink/40 disabled:no-underline md:inline-block">
        Reset filters
      </button>

      {/* Phones: map first, then the numbers (flex order). md and up: numbers, then map, as before. */}
      <div className="mt-2 flex flex-col md:mt-0 md:block">

      {/* KPIs */}
      <section className="order-2 mt-2 grid grid-cols-3 gap-1.5 md:order-none md:mt-3 md:gap-0 md:border-y md:border-line lg:grid-cols-5" aria-label="Key numbers" aria-busy={summary.loading}>
        {summary.error ? (
          <div className="col-span-full">
            <ErrorState error={summary.error} onRetry={summary.reload} title="Couldn't load the numbers" />
          </div>
        ) : !s ? (
          Array.from({ length: 5 }, (_, i) => (
            <div key={i} className={cx(i === 4 && "col-span-2 md:col-span-1", "md:px-4 md:py-4")}>
              <Skeleton className="h-[62px] md:h-16" />
            </div>
          ))
        ) : (
          <>
            <Kpi first label={f.status === "credible" ? "Credible reports" : "Reports"} value={s.in_view} sub="in view" />
            <Kpi label="New this week" value={s.new_this_week} sub={f.status === "credible" ? "credible or better" : "in view"} />
            <Kpi label="Resolved" value={s.resolved_events} sub={'3 "Fixed now" votes each'} />
            <Kpi label="Active hotspots" value={s.active_hotspots} sub="last 30 days" />
            <Kpi wide label="Top category" value={s.top_category?.name_en || "—"} sub={s.top_category ? `${s.top_category.share_display}% of reports` : "no reports yet"} />
          </>
        )}
      </section>

      <div className="contents md:mt-6 md:grid md:grid-cols-[minmax(0,1fr)] md:gap-8 xl:grid-cols-[minmax(0,1fr)_340px]">
        {/* Map card */}
        <section className="order-1 overflow-hidden rounded-2xl border border-line/80 bg-surface md:order-none">
          {/* Desktop/tablet toolbar. Phones use the floating controls on the map instead (MapPhoneControls). */}
          <div className="hidden items-center border-b border-line/70 md:flex md:flex-wrap md:gap-2.5 md:px-4 md:py-3">
            {mode === "2d" ? (
              <>
                <LayerChip on={layers.markers} onClick={() => setLayers({ ...layers, markers: !layers.markers })}>
                  Markers
                </LayerChip>
                <LayerChip on={layers.clusters} onClick={() => setLayers({ ...layers, clusters: !layers.clusters })}>
                  Clusters
                </LayerChip>
                <LayerChip on={layers.heat} onClick={() => setLayers({ ...layers, heat: !layers.heat })}>
                  Heatmap
                </LayerChip>
                <LayerChip on={layers.hotspots} onClick={() => setLayers({ ...layers, hotspots: !layers.hotspots })}>
                  Hotspots
                </LayerChip>
                <Checkbox id="sev" className="ml-1" checked={weight} onChange={setWeight} label="Weight by severity" />
              </>
            ) : (
              <p className="min-h-10 content-center">
                <b className="display">Credible reports, {periodLabel}</b> <span className="text-sm text-primary">{catName || `All ${cats.data?.length || 7} categories`} · {ward ? ward.name_en : "All wards"}</span>
              </p>
            )}
            <div className="ml-auto flex items-center gap-2.5">
              <Segmented
                label="Map view"
                dark
                value={mode}
                onChange={(m) => (m === "3d" && no3d ? null : setMode(m))}
                options={[
                  { value: "2d", label: "2D" },
                  { value: "3d", label: "3D" },
                ]}
              />
              {mode === "2d" && (
                <button onClick={nearMe} className="inline-flex min-h-11 items-center gap-2 rounded-full bg-soft px-4 fs-15 font-bold hover:brightness-95">
                  <Icon name="locate" className="size-5" />
                  Near me
                </button>
              )}
            </div>
          </div>
          <div className="relative h-[calc(100dvh-300px)] min-h-[340px] md:h-[60vh] md:min-h-[420px]">
            {no3d && mode === "2d" && (
              <p className="absolute left-4 top-4 z-10 flex max-w-xs items-start gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-sm shadow-1">
                <Icon name="info" className="mt-0.5 size-4 shrink-0" /> This device can't show the 3D map. You're seeing the 2D map instead. All numbers and lists still work.
              </p>
            )}
            <Suspense fallback={<Skeleton className="size-full rounded-none" />}>
              <MapView
                key={mapTheme}
                ref={ctl}
                points={points.data}
                wards={wardShapes.data}
                grid={grid.data}
                hotspots={hotspots.data?.filter((h) => !f.category || h.category.code === f.category)}
                mode={mode}
                layers={layers}
                weightSeverity={weight}
                until={until}
                focus={focus}
                gridLabel={`${ward ? ward.name_en + ", " : ""}one 250 m square`}
                onOpenReport={setOpen}
                onStage={setStage}
                onFallback={() => {
                  setNo3d(true);
                  setMode("2d");
                }}
              />
            </Suspense>
            <MapControls mode={mode} api={ctl} />
            <MapPhoneControls
              mode={mode}
              setMode={(m) => (m === "3d" && no3d ? null : setMode(m))}
              layers={layers}
              setLayers={setLayers}
              weight={weight}
              setWeight={setWeight}
              onNearMe={nearMe}
            />
            {mapNote && mode === "2d" && !liveTag && (
              <p role="status" className="cp-pill-in absolute left-1/2 top-14 z-10 w-max max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-lg bg-inverse px-3 py-1.5 text-center fs-13 font-semibold text-on-inverse shadow-2 md:top-4">
                The map shows every report. Status and Show resolved change the numbers and lists.
              </p>
            )}
            {liveTag && (
              <span className="absolute left-1/2 top-4 z-10 flex -translate-x-1/2 items-center gap-2 rounded-lg bg-inverse px-3 py-1.5 fs-13 font-bold text-on-inverse shadow-2">
                <span className="relative size-2.5">
                  <span className="cp-ripple absolute inset-0 rounded-full bg-line" />
                  <span className="absolute inset-0 rounded-full bg-line" />
                </span>
                {liveTag}
              </span>
            )}
            <MapLegend mode={mode} stage={stage} layers={layers} weight={weight} approxWards={(wardShapes.data?.features || []).some((w) => w.properties.approximate)} />
          </div>
          {/* Time-lapse: a minor tool, so one slim row. Play adds the reports week by week; the slider picks a week. */}
          {mode === "2d" && (
            <div className="flex items-center gap-2.5 border-t border-line/70 px-3 py-1.5 md:gap-3 md:px-4">
              <button
                type="button"
                onClick={togglePlay}
                aria-pressed={playing}
                aria-label={playing ? "Stop the time-lapse" : "Play the time-lapse, week by week"}
                className="press hit relative grid size-8 shrink-0 place-items-center rounded-full bg-primary text-on-primary hover:brightness-95"
              >
                <Icon name={playing ? "pause" : "play"} className="size-3.5" />
              </button>
              <label htmlFor="timelapse" className="hidden shrink-0 fs-13 font-bold md:block">
                Time-lapse
              </label>
              <input
                id="timelapse"
                type="range"
                min={range.start}
                max={range.end}
                step={7 * DAY}
                value={until ?? range.end}
                onChange={(e) => setUntil(Number(e.target.value) >= range.end - DAY ? null : Number(e.target.value))}
                className="min-w-0 flex-1 accent-[var(--primary)] md:max-w-md"
                aria-label="Time-lapse, week by week"
                aria-valuetext={until ? `Up to ${fmtDate(weekOf.toISOString())}` : "Up to today"}
              />
              <p className="num shrink-0 fs-12 text-primary md:fs-13" aria-live="polite">
                {until ? `Up to ${fmtShort(weekOf.toISOString())}` : "Up to today"}
                <span className="hidden md:inline"> · updated {fmtTime(new Date().toISOString())}</span>
              </p>
            </div>
          )}
        </section>

        {/* Side column */}
        <aside className="order-3 mt-8 space-y-8 md:order-none md:mt-0">
          <section>
            <SideHead>Top hotspots</SideHead>
            {hotspots.loading && <Skeleton className="mt-3 h-40" />}
            {hotspots.data && hs.length === 0 && <p className="mt-3 fs-15 text-ink/80">No hotspots: a hotspot needs 3 credible reports from at least 2 people close together.</p>}
            <ol className="mt-1">
              {hs.map((h, i) => (
                <li key={h.id} className="flex items-center gap-3 border-b border-line/70 py-3">
                  <span className="num w-4 font-bold">{i + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-bold">
                      {h.category.name_en}
                      {h.ward ? `, ${h.ward.name_en}` : ""}
                    </span>
                    <span className="block text-sm text-primary">
                      {h.n_reports} reports from {h.n_users} people
                    </span>
                  </span>
                  <span className="num text-2xl font-extrabold">{Math.round(h.score)}</span>
                  <button onClick={() => setFocus({ lat: h.lat, lon: h.lon, zoom: 16, k: Date.now() })} className="grid size-11 place-items-center rounded-xl border border-line hover:bg-soft/40" aria-label={`Show hotspot ${i + 1} on the map`}>
                    <Icon name="arrowRight" className="size-5" />
                  </button>
                </li>
              ))}
            </ol>
          </section>
          <section>
            <SideHead>Emerging issues</SideHead>
            {alerts.data && alerts.data.length === 0 && <p className="mt-3 fs-15 text-ink/80">No unusual rise in any ward in the last 14 days.</p>}
            <div className="mt-3 space-y-2">
              {(alerts.data || []).slice(0, 2).map((a) => (
                <p key={a.id} className="flex gap-2.5 rounded-r-xl border-l-4 border-warn bg-warn-soft px-3.5 py-3 fs-15 leading-relaxed">
                  <Icon name="trend" className="mt-1 size-4 shrink-0 text-warn" />
                  <span>
                    Unusual rise in <b>{a.category.name_en}</b> reports in {a.ward.name_en} on {fmtShort(a.test_date)}: <b className="num">{a.observed}</b> against about <b className="num">{a.expected ?? "—"}</b> a day.
                  </span>
                </p>
              ))}
            </div>
            <p className="mt-2 text-sm text-primary">Checked every night against the last 28 days.</p>
          </section>
          <section>
            <SideHead>By category</SideHead>
            <div className="mt-3">{s ? catRows.length ? <HBars rows={catRows} /> : <p className="fs-15 text-ink/80">No reports in view.</p> : <Skeleton className="h-36" />}</div>
          </section>
        </aside>
      </div>
      </div>

      <div className="mt-10 grid grid-cols-[minmax(0,1fr)] gap-10 lg:grid-cols-2">
        <section>
          <SideHead>{f.status === "credible" ? "Credible reports per day" : "Reports per day"}</SideHead>
          <div className="mt-4">{s ? <DayBars data={s.trend.slice(-Math.min(s.trend.length, f.period === "year" ? 60 : 31))} /> : <Skeleton className="h-40" />}</div>
        </section>
        <section>
          <SideHead>Ward comparison</SideHead>
          {s && s.wards.length === 0 && <p className="mt-3 fs-15 text-ink/80">No credible reports in this window yet.</p>}
          {s && s.wards.length > 0 && (
            <table className="mt-3 w-full fs-15">
              <thead>
                <tr className="border-b border-line text-left text-sm text-primary">
                  <th className="py-2 pr-3 font-bold">Ward</th>
                  <th className="py-2 pr-3 font-bold">Credible reports</th>
                  <th className="py-2 pr-3 font-bold">Resolved</th>
                  <th className="py-2 font-bold">Top category</th>
                </tr>
              </thead>
              <tbody>
                {s.wards.map((w) => (
                  <tr key={w.ward.id} className="border-b border-line/60">
                    <td className="py-2.5 pr-3">{w.ward.name_en}</td>
                    <td className="num py-2.5 pr-3 font-bold">{w.credible}</td>
                    <td className="num py-2.5 pr-3">{w.resolved_share_display}%</td>
                    <td className="py-2.5">{w.top_category}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
      <ReportDialog id={open} onClose={() => setOpen(null)} />
    </Shell>
  );
}

// The legend starts as a small chip so the map stays clear; a tap opens the key, another tap (or Escape) closes it.
// The colour bar is the map's own ramp (RAMP_STOPS), so the key can't drift from the map. It names the zoom stage
// on screen (MapView stageAt) and lists only the symbols that are switched on.
const RAMP = `linear-gradient(90deg, ${RAMP_STOPS.map(([at, c]) => `${c} ${Math.round(((at - 0.12) / 0.88) * 100)}%`).join(", ")})`;
// What the map draws as you zoom in, in the order you meet it.
const STAGES = [
  ["wards", "Wards", "Each ward, by number of reports"],
  ["areas", "Areas", "Hexagons, each about 170 m across"],
  ["spots", "Spots", "Each report, as a 50 m glow"],
];
function StageIcon({ id }) {
  if (id === "wards") return <span className="block size-4 shrink-0 rounded-[3px] border-[1.5px] border-primary" style={{ background: RAMP_STOPS[1][1] }} />;
  if (id === "areas")
    return (
      <svg viewBox="0 0 16 16" className="size-4 shrink-0" aria-hidden>
        <polygon points="4,1.5 12,1.5 16,8 12,14.5 4,14.5 0,8" fill={RAMP_STOPS[3][1]} />
      </svg>
    );
  return <span className="block size-4 shrink-0 rounded-full" style={{ background: `radial-gradient(circle, ${RAMP_STOPS[4][1]} 0 30%, ${RAMP_STOPS[2][1]} 55%, transparent 72%)` }} />;
}
function MapLegend({ mode, stage, layers, weight, approxWards }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const flat = mode === "2d";
  const current = STAGES.find(([id]) => id === stage) || STAGES[0];
  return (
    <div className="absolute bottom-4 left-4 z-10 max-w-[min(310px,calc(100%-5.5rem))] fs-13 leading-snug" onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
      {open && (
        <div id={panel} className="cp-legend-in mb-2 rounded-xl border border-line/80 bg-surface/95 p-3 shadow-1">
          {flat ? (
            <>
              {layers.heat ? (
                <>
                  <p className="font-bold">Where people report problems</p>
                  <div className="mt-1.5 flex items-center gap-2">
                    <span className="h-2.5 w-20 shrink-0 rounded-full" style={{ background: RAMP }} />
                    <span>{weight ? "Fewer → more, weighted by how serious" : "Fewer → more reports"}</span>
                  </div>
                  <ol className="mt-2.5 space-y-1" aria-label="What the map shows as you zoom in">
                    {STAGES.map(([id, name, text]) => (
                      <li key={id} className={cx("flex items-center gap-2 rounded-lg px-1.5 py-1", id === stage ? "bg-soft/60" : "text-ink/60")} aria-current={id === stage ? "step" : undefined}>
                        <StageIcon id={id} />
                        <span className="min-w-0">
                          <b className={cx(id === stage && "text-ink")}>{name}</b> {text}
                        </span>
                      </li>
                    ))}
                  </ol>
                </>
              ) : (
                <p className="font-bold">Heatmap is off. Turn it on under Layers to see where reports gather.</p>
              )}
              {(layers.heat && !layers.clusters) || layers.hotspots || layers.clusters || approxWards ? (
                <ul className="mt-2 space-y-1.5 border-t border-hair pt-2">
                  {layers.heat && !layers.clusters && (
                    <li className="flex items-center gap-2">
                      <span className="cp-heat-badge pointer-events-none !h-6 !min-w-6 shrink-0 !border-2 !px-1 !text-xs">9</span> Busiest places. Tap to zoom in.
                    </li>
                  )}
                  {layers.hotspots && (
                    <li className="flex items-center gap-2">
                      <span className="h-3.5 w-5 shrink-0 rounded-sm border-2 border-dashed border-warn" /> Hotspot: credible reports from several people
                    </li>
                  )}
                  {layers.clusters && (
                    <li className="flex items-center gap-2">
                      <span className="size-3.5 shrink-0 rounded-full bg-[#1c3d3d]" /> Cluster: reports grouped, with their number
                    </li>
                  )}
                  {approxWards && (
                    <li className="flex items-center gap-2">
                      <span className="h-3.5 w-5 shrink-0 rounded-sm border-[1.5px] border-dashed border-primary" /> Ward edge not mapped yet, drawn as a circle
                    </li>
                  )}
                </ul>
              ) : null}
              <p className="mt-2 border-t border-hair pt-2 text-primary">
                Every report counts, whatever its votes. The Status filter changes the numbers and lists, not the map. A report is a claim: open it to check the evidence.
              </p>
            </>
          ) : (
            <>
              <p className="mt-0">Each column is one 250 m square. Taller and darker means more credible reports.</p>
              <p className="mt-2 flex items-center gap-1.5">
                {COLUMN_STEPS.map(([, c]) => (
                  <span key={c} className="h-3 w-6 rounded-sm" style={{ background: c }} />
                ))}
                <span className="num ml-1">1 to 11+</span>
              </p>
              <p className="mt-2 text-primary">Hotspot outlines show in the 2D view.</p>
            </>
          )}
        </div>
      )}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        className="press flex min-h-11 items-center gap-2 rounded-full border border-line/80 bg-surface/95 px-3.5 fs-14 font-bold shadow-1 hover:bg-surface"
      >
        {flat ? (
          <span className="h-2.5 w-9 rounded-full" style={{ background: RAMP }} aria-hidden />
        ) : (
          <span className="flex gap-0.5" aria-hidden>
            {COLUMN_STEPS.slice(0, 3).map(([, c]) => (
              <span key={c} className="h-2.5 w-2.5 rounded-sm" style={{ background: c }} />
            ))}
          </span>
        )}
        {flat ? (
          <span>
            Legend{layers.heat && <span className="font-semibold text-primary"> · {current[1]}</span>}
          </span>
        ) : (
          "How to read this"
        )}
        <Icon name="chevronDown" className={cx("size-4 transition-transform duration-200", open && "rotate-180")} />
      </button>
    </div>
  );
}
