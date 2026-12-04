"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

type Bucket = {
  lower: number;
  upper: number;
  n: number;
  mean_probability: number;
  observed_rate: number;
  ci_low: number;
  ci_high: number;
};
type Summary = {
  horizon_minutes: number;
  estimator: string;
  market_outcomes: number;
  independent_event_count: number | null;
  brier_score: number | null;
  brier_normal_ci_low: number | null;
  brier_normal_ci_high: number | null;
  ece: number | null;
  max_calibration_error: number | null;
  mean_signed_calibration_error: number | null;
  buckets: Bucket[];
};
type Overview = {
  meta?: {
    ready?: boolean;
    dataset_revision?: string;
    methodology_version?: string;
    generated_at_utc?: string;
    warning?: string;
  };
  data?: {
    forecast_rows?: number;
    verified_events?: number;
    excluded_settlements?: number;
    execution_rows?: number;
    lifecycle_rows?: number;
    outcome_candle_rows?: number;
    data_start_utc?: string;
    data_end_utc?: string;
    calibration_summaries?: Summary[];
  } | null;
  error?: string;
};

const nav = [
  { label: "Overview", href: "/" },
  { label: "Calibration", href: "/calibration" },
  { label: "Horizons", href: "/horizons" },
  { label: "Markets", href: "/markets" },
  { label: "Settlements", href: "/settlements" },
  { label: "Data quality", href: "/data-quality" },
  { label: "Coverage", href: "/coverage" },
  { label: "Bias", href: "/bias" },
  { label: "Segments", href: "/segments" },
  { label: "Recalibration", href: "/recalibration" },
  { label: "Methodology", href: "/methodology" },
];

const FILTERS_CHANGED = "hip4-research-filters-change";
function subscribeToFilters(onChange: () => void) {
  window.addEventListener("popstate", onChange);
  window.addEventListener(FILTERS_CHANGED, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(FILTERS_CHANGED, onChange);
  };
}
function getFilterQuery() {
  return window.location.search;
}
function getServerFilterQuery() {
  return "";
}
function updateOverviewFilter(key: "range" | "horizon", value: string) {
  const params = new URLSearchParams(window.location.search);
  params.set(key, value);
  const query = params.toString();
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
  );
  window.dispatchEvent(new Event(FILTERS_CHANGED));
}

function Mark({ children }: { children: React.ReactNode }) {
  return (
    <span className="mark" aria-hidden="true">
      {children}
    </span>
  );
}

function CalibrationPlot({ buckets }: { buckets: Bucket[] }) {
  const x = (value: number) => 48 + value * 632;
  const y = (value: number) => 212 - value * 192;
  return (
    <div
      className="chart-empty"
      role="img"
      aria-label={
        buckets.length
          ? `Calibration chart with ${buckets.length} populated probability bins and observed outcome frequencies`
          : "Calibration plot unavailable because no eligible forecast observations are available"
      }
    >
      <svg className="empty-plot" viewBox="0 0 700 250" aria-hidden="true">
        <defs>
          <pattern id="dots" width="8" height="8" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r="1" fill="#334047" />
          </pattern>
        </defs>
        {[0, 1, 2, 3, 4].map((i) => (
          <g key={i}>
            <line
              x1="48"
              x2="680"
              y1={20 + i * 48}
              y2={20 + i * 48}
              stroke="#222c31"
            />
            <text x="9" y={24 + i * 48} fill="#748187" fontSize="10">
              {100 - i * 25}%
            </text>
          </g>
        ))}
        {[0, 1, 2, 3, 4].map((i) => (
          <text
            key={i}
            x={48 + i * 158}
            y="246"
            fill="#748187"
            fontSize="10"
            textAnchor="middle"
          >
            {i * 25}%
          </text>
        ))}
        <rect
          x="48"
          y="20"
          width="632"
          height="192"
          fill="url(#dots)"
          opacity=".34"
        />
        <line
          x1="48"
          y1="212"
          x2="680"
          y2="20"
          stroke="#83a098"
          strokeDasharray="5 7"
          strokeWidth="1.5"
        />
        {buckets.map((bucket) => {
          const cx = x(bucket.mean_probability),
            cy = y(bucket.observed_rate);
          const r = Math.min(13, Math.max(3.5, Math.sqrt(bucket.n) * 1.2));
          return (
            <g key={`${bucket.lower}-${bucket.upper}`}>
              <line
                x1={cx}
                x2={cx}
                y1={y(bucket.ci_low)}
                y2={y(bucket.ci_high)}
                stroke="#9bbda8"
                strokeOpacity=".58"
              />
              <circle
                cx={cx}
                cy={cy}
                r={r}
                fill="#a6c9b2"
                fillOpacity=".75"
                stroke="#c8dfce"
                strokeWidth="1"
              >
                <title>{`${Math.round(bucket.lower * 100)}–${Math.round(bucket.upper * 100)}% forecast · ${bucket.n} outcomes · observed ${Math.round(bucket.observed_rate * 100)}% · 95% interval ${Math.round(bucket.ci_low * 100)}–${Math.round(bucket.ci_high * 100)}%`}</title>
              </circle>
            </g>
          );
        })}
        {!buckets.length && (
          <text
            x="365"
            y="117"
            textAnchor="middle"
            fill="#a5b0b1"
            fontSize="12"
          >
            Awaiting eligible forecast observations
          </text>
        )}
      </svg>
      <div className="plot-legend">
        <span>
          <i className="legend-dash" /> Perfect calibration
        </span>
        <span className="legend-muted">
          {buckets.length
            ? "95% Wilson intervals · bubble size = outcomes"
            : "No eligible observations"}
        </span>
      </div>
    </div>
  );
}

export default function Home() {
  const [loadedOverview, setLoadedOverview] = useState<{
    key: string;
    value: Overview;
  } | null>(null);
  const filterQuery = useSyncExternalStore(
    subscribeToFilters,
    getFilterQuery,
    getServerFilterQuery,
  );
  const filterParams = new URLSearchParams(filterQuery);
  const rangeValue = filterParams.get("range");
  const horizonValue = filterParams.get("horizon");
  const range =
    rangeValue && ["7d", "30d", "90d", "all"].includes(rangeValue)
      ? rangeValue
      : "30d";
  const horizon =
    horizonValue && ["1h", "24h", "7d", "last"].includes(horizonValue)
      ? horizonValue
      : "1h";
  const [active, setActive] = useState("Overview");
  useEffect(() => {
    const api = "";
    const days = range === "all" ? 0 : Number.parseInt(range, 10);
    const horizonMinutes =
      horizon === "last"
        ? 0
        : horizon === "1h"
          ? 60
          : horizon === "24h"
            ? 1440
            : 10080;
    const controller = new AbortController();
    const requestKey = `${range}:${horizon}`;
    fetch(
      `${api}/api/v1/overview?days=${days}&horizon_minutes=${horizonMinutes}`,
      { signal: controller.signal },
    )
      .then(async (res) =>
        setLoadedOverview({ key: requestKey, value: await res.json() }),
      )
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError"))
          setLoadedOverview({
            key: requestKey,
            value: { error: "API unavailable" },
          });
      });
    return () => controller.abort();
  }, [range, horizon]);
  const currentKey = `${range}:${horizon}`;
  const overview =
    loadedOverview?.key === currentKey ? loadedOverview.value : null;
  const ready = overview?.meta?.ready === true;
  const selectedHorizon =
    horizon === "last"
      ? 0
      : horizon === "1h"
        ? 60
        : horizon === "24h"
          ? 1440
          : 10080;
  const selectedSummary = overview?.data?.calibration_summaries?.find(
    (summary) => summary.horizon_minutes === selectedHorizon,
  );
  const coverageLabel = (() => {
    const start = overview?.data?.data_start_utc;
    const end = overview?.data?.data_end_utc;
    if (!start || !end) return "Awaiting data";
    const format = new Intl.DateTimeFormat("en-US", {
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
    const startDate = new Date(start),
      endDate = new Date(end);
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime()))
      return "Date range unavailable";
    const first = format.format(startDate).toUpperCase(),
      last = format.format(endDate).toUpperCase();
    return first === last ? first : `${first} – ${last}`;
  })();

  return (
    <main className="shell">
      <aside className="sidebar">
        <a className="brand" href="#top">
          <span className="brand-glyph">
            H<span>4</span>
          </span>
          <span className="brand-name">
            SETTLEMENT
            <br />
            RESEARCH
          </span>
        </a>
        <div className="side-label">WORKSPACE</div>
        <div className="workspace">
          <span className="workspace-dot" />
          Historical markets <span className="chevron">⌄</span>
        </div>
        <nav className="nav-list" aria-label="Research sections">
          {nav.map((item, i) => (
            <a
              key={item.label}
              href={item.href}
              className={`nav-item ${active === item.label ? "selected" : ""}`}
              onClick={() => setActive(item.label)}
            >
              <Mark>
                {["◈", "◌", "⌁", "▤", "◷", "⌗", "◩", "≈", "▦", "↻", "≡"][i]}
              </Mark>
              <span>{item.label}</span>
            </a>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="source-chip">
            <span className="live-dot" /> SOURCE STATUS{" "}
            <strong>{ready ? "READY" : "AUDIT"}</strong>
          </div>
          <p>
            HISTORICAL SNAPSHOT
            <br />
            Hydromancer Reservoir
          </p>
          <a
            href="https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir"
            target="_blank"
            rel="noreferrer"
          >
            Dataset provenance ↗
          </a>
        </div>
      </aside>

      <section className="main-area" id="top">
        <header className="topbar">
          <div className="crumb">
            <span>RESEARCH</span>
            <b>/</b> Overview
          </div>
          <div className="top-actions">
            <span className="snapshot">
              <i /> Historical data · {coverageLabel}
            </span>
            <div className="avatar" aria-label="Local research workspace">
              R
            </div>
          </div>
        </header>
        <div className="content">
          <section className="hero" id="overview">
            <div>
              <div className="eyebrow">
                <span className="eyebrow-line" /> MARKET QUALITY / HIP-4
              </div>
              <h1>
                Do the odds
                <br />
                <em>mean what they say?</em>
              </h1>
              <p className="hero-copy">
                A historical examination of Hyperliquid outcome prices against
                verified settlement evidence. Every observation traceable. Every
                exclusion visible.
              </p>
            </div>
            <div className="hero-aside">
              <span className="aside-index">
                RESEARCH QUESTION&nbsp; / &nbsp;01
              </span>
              <div className="aside-question">
                When the market says <b>70%</b>,<br />
                does it happen about <b>70%</b>
                <br />
                of the time?
              </div>
              <span className="aside-note">
                Binary outcomes · point-in-time prices
              </span>
            </div>
          </section>

          <section className="toolbar" aria-label="Global analysis filters">
            <div className="filter-label">SETTLEMENT WINDOW</div>
            <div
              className="segmented"
              role="group"
              aria-label="Settlement date range"
            >
              {[
                ["7d", "7D"],
                ["30d", "30D"],
                ["90d", "90D"],
                ["all", "ALL"],
              ].map(([key, label]) => (
                <button
                  disabled={!ready}
                  key={key}
                  aria-pressed={range === key}
                  className={range === key ? "active" : ""}
                  onClick={() => updateOverviewFilter("range", key)}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="tool-divider" />
            <label className="select-label">
              FORECAST HORIZON{" "}
              <select
                aria-label="Global forecast horizon"
                disabled={!ready}
                value={horizon}
                onChange={(e) =>
                  updateOverviewFilter("horizon", e.target.value)
                }
              >
                <option value="1h">1 hour</option>
                <option value="24h">24 hours</option>
                <option value="7d">7 days</option>
                <option value="last">Last eligible</option>
              </select>
            </label>
            <div className="filters-right">
              <span className="updated">
                Updated{" "}
                <b>
                  {overview?.meta?.generated_at_utc
                    ? new Date(
                        overview.meta.generated_at_utc,
                      ).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                        timeZone: "UTC",
                      }) + " UTC"
                    : "—"}
                </b>
              </span>
            </div>
          </section>

          <section
            className="metrics-grid"
            aria-label="Dataset coverage metrics"
          >
            <article className="metric-card">
              <div className="metric-top">
                <span>VERIFIED BINARY OUTCOMES</span>
                <Mark>i</Mark>
              </div>
              <div className="metric-value">
                {overview?.data?.verified_events?.toLocaleString() ?? "—"}
              </div>
              <div className="metric-foot">
                <span className="status-pill amber">SOURCE VERIFIED</span>
                <span>Paired payout checks</span>
              </div>
            </article>
            <article className="metric-card">
              <div className="metric-top">
                <span>ELIGIBLE OUTCOME FORECASTS</span>
                <Mark>i</Mark>
              </div>
              <div className="metric-value">
                {selectedSummary?.market_outcomes?.toLocaleString() ?? "—"}
              </div>
              <div className="metric-foot">
                <span className="status-pill neutral">
                  {ready ? "WAREHOUSE" : "NO RESULTS"}
                </span>
                <span>Horizon {horizon}</span>
              </div>
            </article>
            <article className="metric-card">
              <div className="metric-top">
                <span>EXCLUDED FROM CALIBRATION</span>
                <Mark>i</Mark>
              </div>
              <div className="metric-value">
                {overview?.data?.excluded_settlements?.toLocaleString() ?? "—"}
              </div>
              <div className="metric-foot">
                <span className="status-pill neutral">LABEL NOT VERIFIED</span>
                <span>Insufficient or conflicting evidence</span>
              </div>
            </article>
            <article className="metric-card">
              <div className="metric-top">
                <span>DATA COVERAGE</span>
                <Mark>i</Mark>
              </div>
              <div className="metric-value metric-date">{coverageLabel}</div>
              <div className="metric-foot">
                <span className="status-pill green">SOURCE LOADED</span>
                <span>
                  {overview?.meta?.dataset_revision?.slice(0, 8) ??
                    "Revision pending"}
                </span>
              </div>
            </article>
          </section>

          <section className="panel calibration-panel" id="calibration">
            <div className="panel-head">
              <div>
                <div className="section-kicker">01 / RELIABILITY</div>
                <h2>
                  Calibration curve <span className="info-dot">i</span>
                </h2>
                <p>Forecast probability versus observed frequency</p>
              </div>
              <a
                className="export-button"
                href="/api/v1/export?limit=10000"
                target="_blank"
                rel="noreferrer"
              >
                ↓ <span>Export observations</span>
              </a>
            </div>
            <div className="calibration-layout">
              <div className="plot-wrap">
                <CalibrationPlot buckets={selectedSummary?.buckets ?? []} />
              </div>
              <aside className="calibration-stats">
                <div className="stat-row">
                  <span>Brier score</span>
                  <b>{selectedSummary?.brier_score?.toFixed(3) ?? "—"}</b>
                </div>
                <div className="stat-row">
                  <span>95% normal interval</span>
                  <b>
                    {selectedSummary?.brier_normal_ci_low != null &&
                    selectedSummary.brier_normal_ci_high != null
                      ? `${selectedSummary.brier_normal_ci_low.toFixed(3)}–${selectedSummary.brier_normal_ci_high.toFixed(3)}`
                      : "—"}
                  </b>
                </div>
                <div className="stat-row">
                  <span>Expected calibration error</span>
                  <b>{selectedSummary?.ece?.toFixed(3) ?? "—"}</b>
                </div>
                <div className="stat-row">
                  <span>Mean signed error</span>
                  <b>
                    {selectedSummary?.mean_signed_calibration_error?.toFixed(
                      3,
                    ) ?? "—"}
                  </b>
                </div>
                <div className="stat-row">
                  <span>Market outcomes</span>
                  <b>{selectedSummary?.market_outcomes ?? 0}</b>
                </div>
                <div className="cohort-note">
                  <span className="cohort-icon">!</span>
                  <p>
                    Source-verified payout pairs only;{" "}
                    {overview?.data?.excluded_settlements?.toLocaleString() ??
                      "—"}{" "}
                    settlements are excluded from binary calibration because
                    their labels are unverified or insufficiently supported.
                    Results are retrospective; parent-event clustering is
                    unknown.
                  </p>
                </div>
              </aside>
            </div>
            <div className="panel-foot">
              <span>
                10 equal-width probability bins · bubble area ∝ outcomes
              </span>
              <span>Estimator · Last complement-normalized execution</span>
              <span>Anchor · First paired settlement (retrospective)</span>
              <a href="/methodology">Methodology ↗</a>
            </div>
          </section>

          <div className="lower-grid">
            <section className="panel lower-panel" id="horizons">
              <div className="panel-head">
                <div>
                  <div className="section-kicker">02 / TIME</div>
                  <h2>Forecast horizons</h2>
                  <p>How performance changes as settlement approaches</p>
                </div>
                <span className="panel-icon">⌁</span>
              </div>
              <div className="horizon-placeholder">
                <div className="empty-copy">
                  <b>Explore 14 settlement-relative horizons</b>
                  <span>
                    Available, matched-cohort and model outcomes are compared
                    separately where coverage allows.
                  </span>
                </div>
              </div>
              <div className="lower-foot">
                <span>Five estimators · coverage varies</span>
                <a href="/horizons">Compare horizons →</a>
              </div>
            </section>
            <section className="panel lower-panel" id="data-quality">
              <div className="panel-head">
                <div>
                  <div className="section-kicker">03 / PROVENANCE</div>
                  <h2>Evidence &amp; coverage</h2>
                  <p>What supports the current analysis</p>
                </div>
                <span className="panel-icon">⌗</span>
              </div>
              <div className="evidence-list">
                <div>
                  <i className="evidence-check">✓</i>
                  <span>
                    <b>Execution filter</b>
                    <small>Crossed Buy / Sell only</small>
                  </span>
                  <em>VERIFIED</em>
                </div>
                <div>
                  <i className="evidence-check">✓</i>
                  <span>
                    <b>Source schema</b>
                    <small>UTC microsecond timestamps</small>
                  </span>
                  <em>INSPECTED</em>
                </div>
                <div>
                  <i className="evidence-check">✓</i>
                  <span>
                    <b>Settlement labels</b>
                    <small>
                      Paired source payouts; independent metadata check
                      unavailable
                    </small>
                  </span>
                  <em>SOURCE VERIFIED</em>
                </div>
                <div>
                  <i className="evidence-wait">…</i>
                  <span>
                    <b>Outcome metadata</b>
                    <small>
                      Question and event links unavailable in source
                    </small>
                  </span>
                  <em className="pending">UNAVAILABLE</em>
                </div>
              </div>
              <div className="lower-foot">
                <span>
                  Source revision:{" "}
                  {overview?.meta?.dataset_revision?.slice(0, 8) ?? "pending"}
                </span>
                <a href="#settlements">Inspect audit trail →</a>
              </div>
            </section>
          </div>

          <section className="bottom-note" id="methodology">
            <span className="note-symbol">↗</span>
            <div>
              <b>Methodology first.</b> Prices are treated as executions, not
              frictionless fair values. Retrospective settlement-aligned results
              are not presented as implementable forecasts.
            </div>
            <a href="#calibration">
              Read methodology <span>→</span>
            </a>
          </section>
          <footer>
            <span>
              HIP-4 SETTLEMENT RESEARCH <i>·</i> METHODOLOGY v
              {overview?.meta?.methodology_version ?? "0.2.0"}
            </span>
            <span>
              Source: Hydromancer Reservoir <i>·</i> CC BY 4.0
            </span>
          </footer>
        </div>
      </section>
    </main>
  );
}
