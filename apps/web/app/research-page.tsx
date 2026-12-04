"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import "./research.css";

type Payload = {
  meta?: {
    ready?: boolean;
    dataset_revision?: string;
    methodology_version?: string;
    warning?: string;
  };
  data?: unknown;
  warning?: string;
  error?: { message?: string };
};
type CalibrationBucket = {
  lower: number;
  upper: number;
  mean_probability: number;
  observed_rate: number;
  ci_low: number;
  ci_high: number;
  n: number;
};
type CalibrationSummary = {
  estimator: string;
  horizon_minutes: number;
  brier_score: number | null;
  ece: number | null;
  mean_signed_calibration_error: number | null;
  market_outcomes: number;
  buckets: CalibrationBucket[];
};
type CalibrationObservation = {
  outcome_id: number;
  horizon_minutes: number;
  estimator: string;
  affirmative_probability: number | null;
  settlement_label: number | null;
  eligibility_status: string;
  settlement_time: string;
  cutoff: string;
  observation_timestamp: string | null;
  staleness: number | null;
  source_record_id: string | null;
};
type ExplorerBucket = CalibrationBucket & {
  mean_brier_score: number;
  signed_gap: number;
  outcome_ids: number[];
};
type HorizonScore = {
  estimator: string;
  horizon_minutes: number;
  cohort_mode?: string;
  market_outcomes: number;
  matched_outcome_count?: number;
  brier_score: number | null;
  brier_skill_score_50?: number | null;
  ece: number | null;
  mean_signed_calibration_error: number | null;
  missing_observations?: number;
  stale_observations?: number;
  staleness_count?: number;
  staleness_p50?: number | null;
  staleness_p90?: number | null;
  directional_scored_count?: number;
  directional_accuracy?: number | null;
  directional_coverage?: number | null;
  buckets?: CalibrationBucket[];
};
type RecalibrationRun = {
  run_id: string;
  run_created_at_utc: string | null;
  model: string;
  horizon_minutes: number;
  estimator: string;
  out_of_sample_outcomes: number;
  training_outcomes_min: number;
  training_outcomes_median: number;
  training_outcomes_max: number;
  brier_score: number | null;
  original_brier_score_same_cohort: number | null;
  brier_score_delta_vs_original: number | null;
  log_loss: number | null;
  original_log_loss_same_cohort: number | null;
  log_loss_delta_vs_original: number | null;
  test_cutoff_start_utc: string;
  test_cutoff_end_utc: string;
  configuration: Record<string, unknown>;
  dataset_revision: string;
  methodology_version: string;
};
type MarketPricePoint = {
  outcome_side: string;
  observed_at: string;
  affirmative_probability: number;
  side_price: number;
  quantity: number | null;
  volume: number | null;
  source_kind: "execution" | "candle_close";
  coin: string;
  source_record_id: string | null;
};
type MarketForecast = {
  horizon_minutes: number;
  estimator: string;
  cutoff: string;
  observation_timestamp: string | null;
  affirmative_probability: number | null;
  settlement_label: number | null;
  staleness: number | null;
  eligibility_status: string;
  source_record_id: string | null;
};
type MarketSettlement = {
  settlement_time: string;
  settlement_label: number | null;
  status: string;
  source_row_count: number;
  payout_min: number | null;
  payout_min_no: number | null;
  validation_summary: string;
  evidence_source: string;
};
type SettlementEvidence = {
  outcome_side: string;
  coin: string;
  event_timestamp: string;
  payout: number;
  tx_hash: string;
  source_rows: number;
  sample_trade_ids: number[];
  source_revision: string;
  source_file: string;
};
type MarketRecord = {
  market_id: number;
  market_name: string | null;
  observed_tokens: string[];
  identity_status: string;
  settlement_status: string | null;
  settlement_time: string | null;
  settlement_label: number | null;
  forecast_cutoff: string | null;
  forecast_timestamp: string | null;
  forecast_probability: number | null;
  forecast_staleness: number | null;
  forecast_eligibility: string | null;
  pre_cutoff_trade_count: number;
  individual_brier_loss: number | null;
  classification_correct: boolean | null;
};
type SettlementRecord = {
  outcome_id: number;
  settlement_time: string;
  settlement_label: number | null;
  status: string;
  source_row_count: number;
  payout_min: number | null;
  payout_min_no: number | null;
  side_transaction_count: number;
  side_transaction_count_no: number;
  validation_summary: string;
  evidence_source: string;
};
type SettlementTrend = {
  settlement_date: string;
  status: string;
  outcomes: number;
};
const pages: Record<
  string,
  { title: string; eyebrow: string; description: string; endpoint: string }
> = {
  calibration: {
    title: "Calibration",
    eyebrow: "01 / RELIABILITY",
    description:
      "Observed outcome frequency against mean forecast probability, grouped into populated equal-width buckets.",
    endpoint: "/api/v1/calibration/buckets",
  },
  horizons: {
    title: "Forecast horizons",
    eyebrow: "02 / TIME",
    description:
      "Coverage and scores across settlement-relative cutoffs. Sparse horizons remain visible with their actual sample counts.",
    endpoint: "/api/v1/horizons",
  },
  markets: {
    title: "Outcome explorer",
    eyebrow: "03 / MARKETS",
    description:
      "Verified outcome identities from the observed token registry. Descriptions are omitted where source metadata is unavailable.",
    endpoint: "/api/v1/markets?limit=500",
  },
  settlements: {
    title: "Settlement audit",
    eyebrow: "04 / LABELS",
    description:
      "Canonical outcome-level settlement evidence and verification status.",
    endpoint: "/api/v1/settlements?limit=1000",
  },
  "data-quality": {
    title: "Data quality",
    eyebrow: "05 / PROVENANCE",
    description:
      "Execution, lifecycle, settlement and forecast cohort coverage from the local analytical warehouse.",
    endpoint: "/api/v1/data-quality",
  },
  bias: {
    title: "Calibration bias",
    eyebrow: "06 / RESIDUALS",
    description:
      "Signed and absolute calibration gaps by horizon and estimator.",
    endpoint: "/api/v1/bias",
  },
  segments: {
    title: "Segment analysis",
    eyebrow: "07 / COMPARISONS",
    description:
      "Category-level comparisons require verified event metadata; unavailable segments are reported explicitly.",
    endpoint: "/api/v1/segments",
  },
  recalibration: {
    title: "Recalibration lab",
    eyebrow: "08 / EXPERIMENTS",
    description:
      "Expanding-window out-of-sample comparisons against the original forecast and historical base rate.",
    endpoint: "/api/v1/recalibration/runs",
  },
  coverage: {
    title: "Historical coverage",
    eyebrow: "09 / DATA",
    description: "Observed execution and HIP-4 candle coverage by UTC day.",
    endpoint: "/api/v1/coverage",
  },
};

function flatten(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(flatten);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if ("data" in obj && Object.keys(obj).length < 8) return flatten(obj.data);
    if ("calibration_summaries" in obj)
      return flatten(obj.calibration_summaries);
    return [obj];
  }
  return value == null ? [] : [{ value }];
}

const RESEARCH_FILTER_EVENT = "hip4-research-filters-change";
function subscribeToResearchFilters(onChange: () => void) {
  window.addEventListener("popstate", onChange);
  window.addEventListener(RESEARCH_FILTER_EVENT, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(RESEARCH_FILTER_EVENT, onChange);
  };
}
function getResearchFilterQuery() {
  return window.location.search;
}
function getServerResearchFilterQuery() {
  return "";
}

function buildExplorerBuckets(
  rows: CalibrationObservation[],
  binCount: number,
  method: "equal_width" | "equal_frequency",
  confidence: number,
): ExplorerBucket[] {
  const eligible = rows.filter(
    (row) =>
      row.eligibility_status === "eligible" &&
      row.affirmative_probability != null &&
      row.settlement_label != null,
  );
  const groups: CalibrationObservation[][] = Array.from(
    { length: binCount },
    () => [],
  );
  if (method === "equal_width") {
    for (const row of eligible) {
      const probability = row.affirmative_probability as number;
      groups[Math.min(binCount - 1, Math.floor(probability * binCount))].push(
        row,
      );
    }
  } else {
    const byProbability = new Map<number, CalibrationObservation[]>();
    for (const row of eligible) {
      const probability = row.affirmative_probability as number;
      const tiedRows = byProbability.get(probability);
      if (tiedRows) tiedRows.push(row);
      else byProbability.set(probability, [row]);
    }
    const ordered = [...byProbability.entries()].sort(
      ([left], [right]) => left - right,
    );
    let cumulative = 0;
    for (const [, tiedRows] of ordered) {
      const bin = Math.min(
        binCount - 1,
        Math.floor(
          ((cumulative + tiedRows.length / 2) / Math.max(1, eligible.length)) *
            binCount,
        ),
      );
      groups[bin].push(...tiedRows);
      cumulative += tiedRows.length;
    }
  }
  const zByConfidence: Record<number, number> = {
    0.9: 1.6448536269514722,
    0.95: 1.959963984540054,
    0.99: 2.5758293035489004,
  };
  const z = zByConfidence[confidence] ?? zByConfidence[0.95];
  return groups.flatMap((bucketRows, index) => {
    if (!bucketRows.length) return [];
    const n = bucketRows.length;
    const successes = bucketRows.reduce(
      (total, row) => total + (row.settlement_label === 1 ? 1 : 0),
      0,
    );
    const observed = successes / n;
    const meanProbability =
      bucketRows.reduce(
        (total, row) => total + (row.affirmative_probability as number),
        0,
      ) / n;
    const denominator = 1 + (z * z) / n;
    const center = (observed + (z * z) / (2 * n)) / denominator;
    const margin =
      (z * Math.sqrt((observed * (1 - observed)) / n + (z * z) / (4 * n * n))) /
      denominator;
    const lower =
      method === "equal_width"
        ? index / binCount
        : Math.min(
            ...bucketRows.map((row) => row.affirmative_probability as number),
          );
    const upper =
      method === "equal_width"
        ? (index + 1) / binCount
        : Math.max(
            ...bucketRows.map((row) => row.affirmative_probability as number),
          );
    return [
      {
        lower,
        upper,
        n,
        mean_probability: meanProbability,
        observed_rate: observed,
        ci_low: Math.max(0, center - margin),
        ci_high: Math.min(1, center + margin),
        signed_gap: observed - meanProbability,
        mean_brier_score:
          bucketRows.reduce(
            (total, row) =>
              total +
              ((row.affirmative_probability as number) -
                (row.settlement_label as number)) **
                2,
            0,
          ) / n,
        outcome_ids: bucketRows
          .map((row) => row.outcome_id)
          .sort((left, right) => left - right),
      },
    ];
  });
}

function CalibrationExplorer({
  summaries,
  datasetRevision,
  methodologyVersion,
}: {
  summaries: CalibrationSummary[];
  datasetRevision: string;
  methodologyVersion: string;
}) {
  const [exportError, setExportError] = useState<string | null>(null);
  const horizons = [
    ...new Set(summaries.map((item) => item.horizon_minutes)),
  ].sort((a, b) => a - b);
  const estimators = [
    ...new Set(summaries.map((item) => item.estimator)),
  ].sort();
  const [selectedHorizon, setSelectedHorizon] = useState(
    horizons.includes(60) ? 60 : (horizons[0] ?? 60),
  );
  const [selectedEstimator, setSelectedEstimator] = useState(
    estimators.includes("last_complement_normalized_execution")
      ? "last_complement_normalized_execution"
      : (estimators[0] ?? ""),
  );
  const [comparisonHorizons, setComparisonHorizons] = useState<number[]>([]);
  const [comparisonEstimators, setComparisonEstimators] = useState<string[]>(
    [],
  );
  const [comparisonResult, setComparisonResult] = useState<{
    key: string;
    series: {
      horizon: number;
      estimator: string;
      rows: CalibrationObservation[];
    }[];
    error?: string;
  } | null>(null);
  const [chartMode, setChartMode] = useState("reliability");
  const [binCount, setBinCount] = useState(10);
  const [binning, setBinning] = useState<"equal_width" | "equal_frequency">(
    "equal_width",
  );
  const [confidence, setConfidence] = useState(0.95);
  const [showIntervals, setShowIntervals] = useState(true);
  const [showSamples, setShowSamples] = useState(true);
  const [minimumBucketSize, setMinimumBucketSize] = useState(1);
  const [selectedBucket, setSelectedBucket] = useState<ExplorerBucket | null>(
    null,
  );
  const [observationResult, setObservationResult] = useState<{
    key: string;
    rows: CalibrationObservation[];
    error?: string;
    truncated?: boolean;
  } | null>(null);
  const selected = summaries.find(
    (item) =>
      item.horizon_minutes === selectedHorizon &&
      item.estimator === selectedEstimator,
  );
  const observationKey = `${selectedHorizon}:${selectedEstimator}`;
  const observations =
    observationResult?.key === observationKey ? observationResult.rows : [];
  const eligibleObservations = observations.filter(
    (row) =>
      row.eligibility_status === "eligible" &&
      row.affirmative_probability != null &&
      row.settlement_label != null,
  );
  const allBuckets = buildExplorerBuckets(
    observations,
    binCount,
    binning,
    confidence,
  );
  const chartBuckets = allBuckets.filter(
    (bucket) => bucket.n >= minimumBucketSize,
  );
  const histogram = Array.from({ length: binCount }, (_, index) => ({
    index,
    count: eligibleObservations.filter(
      (row) =>
        Math.min(
          binCount - 1,
          Math.floor((row.affirmative_probability as number) * binCount),
        ) === index,
    ).length,
  }));
  const brierScore = eligibleObservations.length
    ? eligibleObservations.reduce(
        (total, row) =>
          total +
          ((row.affirmative_probability as number) -
            (row.settlement_label as number)) **
            2,
        0,
      ) / eligibleObservations.length
    : null;
  const ece = eligibleObservations.length
    ? allBuckets.reduce(
        (total, bucket) =>
          total +
          (bucket.n / eligibleObservations.length) *
            Math.abs(bucket.signed_gap),
        0,
      )
    : null;
  const meanSignedError = eligibleObservations.length
    ? eligibleObservations.reduce(
        (total, row) =>
          total +
          (row.settlement_label as number) -
          (row.affirmative_probability as number),
        0,
      ) / eligibleObservations.length
    : null;
  const loadKey = observationKey;
  const comparisonKey = `${selectedEstimator}|${comparisonHorizons
    .slice()
    .sort((left, right) => left - right)
    .join(",")}|${comparisonEstimators.slice().sort().join(",")}`;
  const selectedHorizonValues = comparisonHorizons.length
    ? comparisonHorizons
    : [selectedHorizon];
  const selectedEstimatorValues = comparisonEstimators.length
    ? comparisonEstimators
    : [selectedEstimator];
  const selectedComparisonCount = selectedHorizonValues
    .flatMap((horizon) =>
      selectedEstimatorValues.map((estimator) => ({ horizon, estimator })),
    )
    .filter(
      (item) =>
        item.horizon !== selectedHorizon ||
        item.estimator !== selectedEstimator,
    ).length;
  const comparisonSelectionError =
    selectedComparisonCount > 3
      ? "Choose at most three comparison horizon and estimator combinations at once."
      : null;
  useEffect(() => {
    if (!selectedEstimator) return;
    const controller = new AbortController();
    const params = new URLSearchParams({
      limit: "10001",
      horizon_minutes: String(selectedHorizon),
      estimator: selectedEstimator,
      cohort: "eligible",
    });
    fetch(`/api/v1/calibration/observations?${params}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok)
          throw new Error(
            payload.error?.message ??
              "Underlying observations could not be loaded.",
          );
        const rows = flatten(
          payload.data,
        ) as unknown as CalibrationObservation[];
        setObservationResult({
          key: loadKey,
          rows: rows.length > 10_000 ? [] : rows,
          truncated: rows.length > 10_000,
        });
      })
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError"))
          setObservationResult({
            key: loadKey,
            rows: [],
            error:
              error instanceof Error
                ? error.message
                : "Underlying observations could not be loaded.",
          });
      });
    return () => controller.abort();
  }, [loadKey, selectedEstimator, selectedHorizon]);
  useEffect(() => {
    const horizonValues = comparisonHorizons.length
      ? comparisonHorizons
      : [selectedHorizon];
    const estimatorValues = comparisonEstimators.length
      ? comparisonEstimators
      : [selectedEstimator];
    const selected = horizonValues
      .flatMap((horizon) =>
        estimatorValues.map((estimator) => ({ horizon, estimator })),
      )
      .filter(
        (item) =>
          item.horizon !== selectedHorizon ||
          item.estimator !== selectedEstimator,
      );
    if (!selected.length || !selectedEstimator || selected.length > 3) return;
    const controller = new AbortController();
    Promise.all(
      selected.map(async ({ horizon, estimator }) => {
        const params = new URLSearchParams({
          limit: "10001",
          horizon_minutes: String(horizon),
          estimator,
          cohort: "eligible",
        });
        const response = await fetch(
          `/api/v1/calibration/observations?${params}`,
          { signal: controller.signal },
        );
        const payload = await response.json();
        if (!response.ok)
          throw new Error(
            payload.error?.message ??
              `Could not load the ${horizon}-minute comparison.`,
          );
        const rows = flatten(
          payload.data,
        ) as unknown as CalibrationObservation[];
        if (rows.length > 10_000)
          throw new Error(
            `The ${horizon}-minute comparison exceeds the 10,000-row interactive limit and was omitted.`,
          );
        return { horizon, estimator, rows };
      }),
    )
      .then((series) => {
        if (!controller.signal.aborted)
          setComparisonResult({ key: comparisonKey, series });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setComparisonResult({
            key: comparisonKey,
            series: [],
            error:
              error instanceof Error
                ? error.message
                : "A comparison horizon could not be loaded.",
          });
      });
    return () => controller.abort();
  }, [
    comparisonEstimators,
    comparisonHorizons,
    comparisonKey,
    selectedEstimator,
    selectedHorizon,
  ]);
  const comparisonSeries =
    comparisonResult?.key === comparisonKey ? comparisonResult.series : [];
  const comparisonColors = [
    "#e8a66c",
    "#83bde0",
    "#d98ca2",
    "#d2bf78",
    "#b3a0dc",
  ];
  const comparisonBucketSeries = comparisonSeries.map((series) => ({
    ...series,
    buckets: buildExplorerBuckets(
      series.rows,
      binCount,
      binning,
      confidence,
    ).filter((bucket) => bucket.n >= minimumBucketSize),
  }));
  const label = (minutes: number) =>
    minutes === 0
      ? "At settlement"
      : minutes < 60
        ? `${minutes} min`
        : minutes % 1440 === 0
          ? `${minutes / 1440} day${minutes === 1440 ? "" : "s"}`
          : minutes % 60 === 0
            ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}`
            : `${minutes} min`;
  const x = (p: number) => 56 + p * 624;
  const y = (p: number) => 264 - p * 232;
  const downloadChart = async (format: "svg" | "png") => {
    setExportError(null);
    if (!selected) return;
    const source = document.querySelector<SVGSVGElement>(".calibration-chart");
    if (!source) return;
    const svg = source.cloneNode(true) as SVGSVGElement;
    const namespace = "http://www.w3.org/2000/svg";
    svg.setAttribute("xmlns", namespace);
    svg.setAttribute("width", "1440");
    svg.setAttribute("height", "640");
    const background = document.createElementNS(namespace, "rect");
    background.setAttribute("width", "100%");
    background.setAttribute("height", "100%");
    background.setAttribute("fill", "#0b1012");
    svg.insertBefore(background, svg.firstChild);
    const styles = document.createElementNS(namespace, "style");
    styles.textContent =
      ".chart-grid{stroke:#293533;stroke-width:1}.chart-tick{fill:#a8b4ad;font:11px Arial,sans-serif}.chart-axis{fill:#b7c3bc;font:9px Arial,sans-serif;letter-spacing:1.2px}.perfect-line{stroke:#d2be91;stroke-width:1.5;stroke-dasharray:6 6}.chart-interval{stroke:#a5c9b3;stroke-width:1.5;opacity:.9}.chart-point{fill:#b4d4bf;fill-opacity:.88;stroke:#e1eee5;stroke-width:1.2}.expected-bar{fill:#d2be91;fill-opacity:.7}.observed-bar{fill:#a5c9b3;fill-opacity:.88}.comparison-curve{fill:none;stroke-width:2}.histogram-bar{fill:#8eb59b;fill-opacity:.78}";
    svg.insertBefore(styles, background.nextSibling);
    const metadata = document.createElementNS(namespace, "metadata");
    metadata.textContent = JSON.stringify({
      project: "HIP-4 Settlement Research",
      source: "Hydromancer/hyperliquid-reservoir",
      dataset_revision: datasetRevision,
      methodology_version: methodologyVersion,
      date_range: "all_available",
      forecast_horizon_minutes: selected.horizon_minutes,
      estimator: selected.estimator,
      comparison_horizons_minutes: comparisonHorizons,
      comparison_estimators: comparisonEstimators,
      chart_mode: chartMode,
      probability_bins: binCount,
      binning_method: binning,
      confidence_level: confidence,
      cohort_mode: "eligible source-verified settlement observations",
      anchor: "first_verified_settlement; retrospective",
      weighting: "equal weight per verified market outcome",
      outcome_count: selected.market_outcomes,
      generated_at_utc: new Date().toISOString(),
    });
    svg.insertBefore(metadata, styles.nextSibling);
    const markup = new XMLSerializer().serializeToString(svg);
    const svgBlob = new Blob([markup], { type: "image/svg+xml;charset=utf-8" });
    const baseName = `hip4-calibration-${selected.horizon_minutes}m-${datasetRevision.slice(0, 8)}`;
    let downloadBlob = svgBlob;
    if (format === "png") {
      const objectUrl = URL.createObjectURL(svgBlob);
      try {
        downloadBlob = await new Promise<Blob>((resolve, reject) => {
          const image = new Image();
          image.onload = () => {
            const canvas = document.createElement("canvas");
            canvas.width = 1440;
            canvas.height = 640;
            const context = canvas.getContext("2d");
            if (!context)
              return reject(
                new Error("PNG export is unavailable in this browser."),
              );
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            canvas.toBlob(
              (blob) =>
                blob
                  ? resolve(blob)
                  : reject(new Error("Could not encode the chart as PNG.")),
              "image/png",
            );
          };
          image.onerror = () =>
            reject(new Error("Could not render the chart for PNG export."));
          image.src = objectUrl;
        });
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    }
    const objectUrl = URL.createObjectURL(downloadBlob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = `${baseName}.${format}`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  };
  const downloadConfiguration = () => {
    if (!selected) return;
    const configuration = {
      project: "HIP-4 Settlement Research",
      dataset_revision: datasetRevision,
      methodology_version: methodologyVersion,
      source: "Hydromancer/hyperliquid-reservoir",
      date_range: "all_available",
      filters: {
        horizon_minutes: selected.horizon_minutes,
        estimator: selected.estimator,
        comparison_horizons_minutes: comparisonHorizons,
        comparison_estimators: comparisonEstimators,
      },
      chart: {
        mode: chartMode,
        probability_bins: binCount,
        binning_method: binning,
        confidence_level: confidence,
        show_intervals: showIntervals,
        show_sample_sizes: showSamples,
        minimum_bucket_size: minimumBucketSize,
      },
      cohort_mode: "eligible source-verified settlement observations",
      weighting: "equal weight per verified market outcome",
      generated_at_utc: new Date().toISOString(),
    };
    const url = URL.createObjectURL(
      new Blob([`${JSON.stringify(configuration, null, 2)}\n`], {
        type: "application/json",
      }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `hip4-research-config-${selected.horizon_minutes}m-${datasetRevision.slice(0, 8)}.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const downloadBucketObservations = (bucket: ExplorerBucket) => {
    const ids = new Set(bucket.outcome_ids);
    const selectedRows = observations.filter((row) => ids.has(row.outcome_id));
    const columns: (keyof CalibrationObservation)[] = [
      "outcome_id",
      "settlement_time",
      "cutoff",
      "observation_timestamp",
      "horizon_minutes",
      "estimator",
      "affirmative_probability",
      "settlement_label",
      "staleness",
      "eligibility_status",
      "source_record_id",
    ];
    const escape = (value: unknown) =>
      `"${String(value ?? "").replaceAll('"', '""')}"`;
    const csv =
      [
        columns.join(","),
        ...selectedRows.map((row) =>
          columns.map((column) => escape(row[column])).join(","),
        ),
      ].join("\n") + "\n";
    const url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `hip4-calibration-bucket-${Math.round(bucket.lower * 100)}-${Math.round(bucket.upper * 100)}-${selectedHorizon}m.csv`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const api = "";
  const visibleSummary = summaries.find(
    (row) =>
      row.horizon_minutes === selectedHorizon &&
      row.estimator === selectedEstimator,
  );
  const visibleHistogramMax = Math.max(
    1,
    ...histogram.map((item) => item.count),
  );
  return (
    <>
      <section className="panel calibration-explorer">
        <div className="panel-head calibration-heading">
          <div>
            <div className="section-kicker">CALIBRATION EXPLORER</div>
            <h2>Observed frequency by forecast probability</h2>
            <p>Recomputed from eligible, source-verified outcome forecasts.</p>
          </div>
          <div className="chart-export-actions">
            <button
              type="button"
              className="export-button"
              onClick={() =>
                void downloadChart("svg").catch(() =>
                  setExportError("Chart export failed in this browser."),
                )
              }
            >
              ↓ SVG
            </button>
            <button
              type="button"
              className="export-button"
              onClick={() =>
                void downloadChart("png").catch(() =>
                  setExportError("PNG export failed in this browser."),
                )
              }
            >
              ↓ PNG
            </button>
            <button
              type="button"
              className="export-button"
              onClick={downloadConfiguration}
            >
              ↓ Config
            </button>
          </div>
        </div>
        <div
          className="explorer-controls"
          aria-label="Calibration analysis controls"
        >
          <label>
            Forecast horizon
            <select
              aria-label="Calibration forecast horizon"
              value={selectedHorizon}
              onChange={(event) => {
                setSelectedHorizon(Number(event.target.value));
                setSelectedBucket(null);
              }}
            >
              {horizons.map((minutes) => (
                <option key={minutes} value={minutes}>
                  {label(minutes)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Probability estimator
            <select
              aria-label="Probability estimator"
              value={selectedEstimator}
              onChange={(event) => {
                setSelectedEstimator(event.target.value);
                setSelectedBucket(null);
              }}
            >
              {estimators.map((estimator) => (
                <option key={estimator} value={estimator}>
                  {estimator.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </label>
          <label>
            Compare horizons
            <select
              aria-label="Comparison horizons"
              multiple
              size={3}
              value={comparisonHorizons.map(String)}
              onChange={(event) =>
                setComparisonHorizons(
                  Array.from(event.target.selectedOptions, (option) =>
                    Number(option.value),
                  ),
                )
              }
            >
              {horizons.map((minutes) => (
                <option key={minutes} value={minutes}>
                  {label(minutes)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Compare estimators
            <select
              aria-label="Comparison estimators"
              multiple
              size={3}
              value={comparisonEstimators}
              onChange={(event) =>
                setComparisonEstimators(
                  Array.from(
                    event.target.selectedOptions,
                    (option) => option.value,
                  ),
                )
              }
            >
              {estimators.map((estimator) => (
                <option key={estimator} value={estimator}>
                  {estimator.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </label>
          <label>
            Chart mode
            <select
              aria-label="Calibration chart mode"
              value={chartMode}
              onChange={(event) => setChartMode(event.target.value)}
            >
              <option value="reliability">Reliability curve</option>
              <option value="scatter">Bucket scatterplot</option>
              <option value="bubble">Sample-weighted bubbles</option>
              <option value="bars">Expected vs observed bars</option>
              <option value="residual">Calibration residuals</option>
              <option value="confidence">Confidence reliability</option>
            </select>
          </label>
          <label>
            Probability buckets
            <select
              aria-label="Probability bucket count"
              value={binCount}
              onChange={(event) => {
                setBinCount(Number(event.target.value));
                setSelectedBucket(null);
              }}
            >
              <option value="5">5</option>
              <option value="10">10</option>
              <option value="20">20</option>
            </select>
          </label>
          <label>
            Binning method
            <select
              aria-label="Binning method"
              value={binning}
              onChange={(event) => {
                setBinning(
                  event.target.value as "equal_width" | "equal_frequency",
                );
                setSelectedBucket(null);
              }}
            >
              <option value="equal_width">Equal width</option>
              <option value="equal_frequency">Equal frequency</option>
            </select>
          </label>
          <label>
            Confidence level
            <select
              aria-label="Confidence level"
              value={confidence}
              onChange={(event) => {
                setConfidence(Number(event.target.value));
                setSelectedBucket(null);
              }}
            >
              <option value="0.9">90%</option>
              <option value="0.95">95%</option>
              <option value="0.99">99%</option>
            </select>
          </label>
          <label>
            Minimum outcomes
            <select
              aria-label="Minimum outcomes per displayed bucket"
              value={minimumBucketSize}
              onChange={(event) =>
                setMinimumBucketSize(Number(event.target.value))
              }
            >
              <option value="1">1</option>
              <option value="5">5</option>
              <option value="10">10</option>
              <option value="25">25</option>
            </select>
          </label>
          <label className="explorer-check">
            <input
              type="checkbox"
              checked={showIntervals}
              onChange={(event) => setShowIntervals(event.target.checked)}
            />{" "}
            Show confidence intervals
          </label>
          <label className="explorer-check">
            <input
              type="checkbox"
              checked={showSamples}
              onChange={(event) => setShowSamples(event.target.checked)}
            />{" "}
            Show sample sizes
          </label>
        </div>
        <p className="calibration-caveat explorer-control-note">
          Select at most three comparison combinations. Selecting only horizons
          or only estimators compares each with the active view; selecting both
          forms their cross-product. Weighting is equal per outcome because
          parent-event identities are unavailable.
        </p>
        {selectedComparisonCount > 0 &&
          selectedComparisonCount <= 3 &&
          comparisonResult?.key !== comparisonKey && (
            <p className="research-state" role="status">
              Loading comparison cohorts…
            </p>
          )}
        {comparisonSelectionError && (
          <p className="export-error" role="alert">
            {comparisonSelectionError}
          </p>
        )}
        {comparisonResult?.key === comparisonKey && comparisonResult.error && (
          <p className="export-error" role="alert">
            {comparisonResult.error}
          </p>
        )}
        {exportError && (
          <p className="export-error" role="status">
            {exportError}
          </p>
        )}
        {observationResult?.key === observationKey &&
          observationResult.error && (
            <p className="export-error" role="alert">
              {observationResult.error}
            </p>
          )}
        {observationResult?.key !== observationKey ? (
          <p className="research-state" role="status">
            Loading underlying forecast observations…
          </p>
        ) : observationResult.truncated ? (
          <p className="research-state">
            This cohort exceeds the 10,000-row interactive limit. The chart is
            withheld to avoid displaying a partial calibration estimate.
          </p>
        ) : eligibleObservations.length ? (
          <>
            <div className="calibration-chart-wrap">
              <svg
                className="calibration-chart"
                viewBox="0 0 720 320"
                role="img"
                aria-labelledby="calibration-chart-title calibration-chart-desc"
              >
                <title id="calibration-chart-title">
                  {chartMode.replaceAll("_", " ")} at {label(selectedHorizon)}
                </title>
                <desc id="calibration-chart-desc">
                  {chartMode === "residual"
                    ? "Signed observed-minus-forecast calibration gap by mean forecast probability, with zero indicating no average gap."
                    : "Forecast probability on the horizontal axis and observed outcome frequency on the vertical axis. The dashed diagonal represents perfect calibration. Every point summarizes eligible market outcomes in its probability bucket."}
                </desc>
                {chartMode === "residual" ? (
                  <>
                    {[1, 0.5, 0, -0.5, -1].map((tick) => {
                      const yy = 148 - tick * 110;
                      return (
                        <g key={tick}>
                          <line
                            x1="56"
                            x2="680"
                            y1={yy}
                            y2={yy}
                            className="chart-grid"
                          />
                          <text
                            x="44"
                            y={yy + 4}
                            textAnchor="end"
                            className="chart-tick"
                          >{`${tick > 0 ? "+" : ""}${Math.round(tick * 100)}%`}</text>
                        </g>
                      );
                    })}
                    <line
                      x1="56"
                      x2="680"
                      y1="148"
                      y2="148"
                      className="perfect-line"
                    />
                    <text
                      transform="translate(13 148) rotate(-90)"
                      textAnchor="middle"
                      className="chart-axis"
                    >
                      OBSERVED − FORECAST
                    </text>
                    {comparisonBucketSeries.map((series, seriesIndex) => (
                      <g key={`${series.estimator}-${series.horizon}`}>
                        <polyline
                          points={series.buckets
                            .map(
                              (bucket) =>
                                `${x(bucket.mean_probability)},${148 - bucket.signed_gap * 110}`,
                            )
                            .join(" ")}
                          fill="none"
                          stroke={comparisonColors[seriesIndex]}
                          strokeWidth="2"
                          strokeDasharray={seriesIndex % 2 ? "5 4" : undefined}
                        />
                        {series.buckets.map((bucket) => (
                          <circle
                            key={`${series.estimator}-${series.horizon}-${bucket.lower}`}
                            cx={x(bucket.mean_probability)}
                            cy={148 - bucket.signed_gap * 110}
                            r="4"
                            fill={comparisonColors[seriesIndex]}
                          >
                            <title>{`${label(series.horizon)} · ${series.estimator.replaceAll("_", " ")} · signed gap ${(bucket.signed_gap * 100).toFixed(1)}%`}</title>
                          </circle>
                        ))}
                      </g>
                    ))}
                    {chartBuckets.map((bucket) => (
                      <circle
                        key={`${bucket.lower}-${bucket.upper}`}
                        cx={x(bucket.mean_probability)}
                        cy={148 - bucket.signed_gap * 110}
                        r={
                          showSamples
                            ? Math.max(
                                4,
                                Math.min(15, Math.sqrt(bucket.n) * 1.3),
                              )
                            : 5
                        }
                        className="chart-point selectable-point"
                        tabIndex={0}
                        role="button"
                        aria-label={`${bucket.n} outcomes, mean forecast ${(bucket.mean_probability * 100).toFixed(1)} percent, signed calibration gap ${(bucket.signed_gap * 100).toFixed(1)} percent`}
                        onClick={() => setSelectedBucket(bucket)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            setSelectedBucket(bucket);
                          }
                        }}
                      >
                        <title>{`${bucket.n} outcomes · signed gap ${(bucket.signed_gap * 100).toFixed(1)}%`}</title>
                      </circle>
                    ))}
                  </>
                ) : (
                  <>
                    {[0, 0.25, 0.5, 0.75, 1].map((tick) => (
                      <g key={tick}>
                        <line
                          x1="56"
                          x2="680"
                          y1={y(tick)}
                          y2={y(tick)}
                          className="chart-grid"
                        />
                        <line
                          x1={x(tick)}
                          x2={x(tick)}
                          y1="32"
                          y2="264"
                          className="chart-grid vertical"
                        />
                        <text
                          x="44"
                          y={y(tick) + 4}
                          textAnchor="end"
                          className="chart-tick"
                        >
                          {Math.round(tick * 100)}%
                        </text>
                        <text
                          x={x(tick)}
                          y="284"
                          textAnchor="middle"
                          className="chart-tick"
                        >
                          {Math.round(tick * 100)}%
                        </text>
                      </g>
                    ))}
                    {chartMode !== "bars" && (
                      <line
                        x1={x(0)}
                        y1={y(0)}
                        x2={x(1)}
                        y2={y(1)}
                        className="perfect-line"
                      />
                    )}
                    {chartMode !== "bars" &&
                      comparisonBucketSeries.map((series, seriesIndex) => (
                        <g key={`${series.estimator}-${series.horizon}`}>
                          <polyline
                            points={series.buckets
                              .map(
                                (bucket) =>
                                  `${x(bucket.mean_probability)},${y(bucket.observed_rate)}`,
                              )
                              .join(" ")}
                            fill="none"
                            stroke={comparisonColors[seriesIndex]}
                            strokeWidth="2"
                            strokeDasharray={
                              seriesIndex % 2 ? "5 4" : undefined
                            }
                          />
                          {series.buckets.map((bucket) => (
                            <circle
                              key={`${series.estimator}-${series.horizon}-${bucket.lower}`}
                              cx={x(bucket.mean_probability)}
                              cy={y(bucket.observed_rate)}
                              r="4"
                              fill={comparisonColors[seriesIndex]}
                            >
                              <title>{`${label(series.horizon)} · ${series.estimator.replaceAll("_", " ")} · ${bucket.n} outcomes`}</title>
                            </circle>
                          ))}
                        </g>
                      ))}
                    {chartMode === "bars" &&
                      comparisonBucketSeries.map((series, seriesIndex) => (
                        <g key={`${series.estimator}-${series.horizon}`}>
                          {series.buckets.map((bucket) => (
                            <circle
                              key={`${series.estimator}-${series.horizon}-${bucket.lower}`}
                              cx={x(bucket.mean_probability)}
                              cy={y(bucket.observed_rate)}
                              r="4"
                              fill={comparisonColors[seriesIndex]}
                            >
                              <title>{`${label(series.horizon)} · ${series.estimator.replaceAll("_", " ")} · observed ${(bucket.observed_rate * 100).toFixed(1)}%`}</title>
                            </circle>
                          ))}
                        </g>
                      ))}
                    {chartMode === "bars"
                      ? chartBuckets.map((bucket) => {
                          const center = x(bucket.mean_probability);
                          const width = Math.max(
                            4,
                            Math.min(
                              18,
                              500 / Math.max(1, chartBuckets.length),
                            ),
                          );
                          return (
                            <g
                              key={`${bucket.lower}-${bucket.upper}`}
                              className="selectable-point"
                              role="button"
                              tabIndex={0}
                              aria-label={`${bucket.n} outcomes: expected ${(bucket.mean_probability * 100).toFixed(1)} percent, observed ${(bucket.observed_rate * 100).toFixed(1)} percent`}
                              onClick={() => setSelectedBucket(bucket)}
                              onKeyDown={(event) => {
                                if (
                                  event.key === "Enter" ||
                                  event.key === " "
                                ) {
                                  event.preventDefault();
                                  setSelectedBucket(bucket);
                                }
                              }}
                            >
                              <rect
                                x={center - width - 1}
                                y={y(bucket.mean_probability)}
                                width={width}
                                height={264 - y(bucket.mean_probability)}
                                className="expected-bar"
                              />
                              <rect
                                x={center + 1}
                                y={y(bucket.observed_rate)}
                                width={width}
                                height={264 - y(bucket.observed_rate)}
                                className="observed-bar"
                              >
                                <title>{`${bucket.n} outcomes · expected ${(bucket.mean_probability * 100).toFixed(1)}% · observed ${(bucket.observed_rate * 100).toFixed(1)}%`}</title>
                              </rect>
                            </g>
                          );
                        })
                      : chartBuckets.map((bucket) => {
                          const radius =
                            chartMode === "bubble"
                              ? Math.max(
                                  4,
                                  Math.min(15, Math.sqrt(bucket.n) * 1.5),
                                )
                              : 5;
                          const showCi =
                            showIntervals &&
                            (chartMode === "confidence" ||
                              chartMode === "reliability" ||
                              chartMode === "bubble");
                          return (
                            <g key={`${bucket.lower}-${bucket.upper}`}>
                              {showCi && (
                                <>
                                  <line
                                    x1={x(bucket.mean_probability)}
                                    x2={x(bucket.mean_probability)}
                                    y1={y(bucket.ci_low)}
                                    y2={y(bucket.ci_high)}
                                    className="chart-interval"
                                  />
                                  <line
                                    x1={x(bucket.mean_probability) - 4}
                                    x2={x(bucket.mean_probability) + 4}
                                    y1={y(bucket.ci_low)}
                                    y2={y(bucket.ci_low)}
                                    className="chart-interval"
                                  />
                                  <line
                                    x1={x(bucket.mean_probability) - 4}
                                    x2={x(bucket.mean_probability) + 4}
                                    y1={y(bucket.ci_high)}
                                    y2={y(bucket.ci_high)}
                                    className="chart-interval"
                                  />
                                </>
                              )}
                              <circle
                                cx={x(bucket.mean_probability)}
                                cy={y(bucket.observed_rate)}
                                r={radius}
                                className="chart-point selectable-point"
                                tabIndex={0}
                                role="button"
                                aria-label={`${bucket.n} outcomes; mean forecast ${(bucket.mean_probability * 100).toFixed(1)} percent; observed frequency ${(bucket.observed_rate * 100).toFixed(1)} percent`}
                                onClick={() => setSelectedBucket(bucket)}
                                onKeyDown={(event) => {
                                  if (
                                    event.key === "Enter" ||
                                    event.key === " "
                                  ) {
                                    event.preventDefault();
                                    setSelectedBucket(bucket);
                                  }
                                }}
                              >
                                <title>{`${bucket.n} outcomes · mean forecast ${(bucket.mean_probability * 100).toFixed(1)}% · observed ${(bucket.observed_rate * 100).toFixed(1)}% · ${confidence * 100}% Wilson interval ${(bucket.ci_low * 100).toFixed(1)}–${(bucket.ci_high * 100).toFixed(1)}%`}</title>
                              </circle>
                              {showSamples && (
                                <text
                                  x={x(bucket.mean_probability)}
                                  y={y(bucket.observed_rate) - radius - 4}
                                  textAnchor="middle"
                                  className="chart-tick chart-sample-label"
                                >
                                  {bucket.n}
                                </text>
                              )}
                            </g>
                          );
                        })}
                  </>
                )}
                <text
                  x="363"
                  y="313"
                  textAnchor="middle"
                  className="chart-axis"
                >
                  MEAN FORECAST PROBABILITY
                </text>
              </svg>
            </div>
            <div className="calibration-legend">
              <span>
                <i className="legend-diagonal" />
                {chartMode === "residual"
                  ? "Zero calibration gap"
                  : chartMode === "bars"
                    ? "Paired bucket estimates"
                    : "Perfect calibration"}
              </span>
              {chartMode === "bars" ? (
                <>
                  <span>
                    <i className="expected-key" />
                    Expected
                  </span>
                  <span>
                    <i className="observed-key" />
                    Observed
                  </span>
                </>
              ) : (
                showIntervals && (
                  <span>
                    <i className="legend-interval" />
                    {Math.round(confidence * 100)}% Wilson interval
                  </span>
                )
              )}
              {chartMode === "bubble" && (
                <span>Bubble area scales with outcome count</span>
              )}
              {comparisonBucketSeries.map((series, index) => (
                <span key={`${series.estimator}-${series.horizon}`}>
                  <i
                    className="comparison-key"
                    style={{ background: comparisonColors[index] }}
                  />
                  {label(series.horizon)} ·{" "}
                  {series.estimator.replaceAll("_", " ")}
                </span>
              ))}
              <span>Equal weight per outcome</span>
            </div>
            <div className="histogram-block">
              <div className="section-kicker">
                FORECAST PROBABILITY DISTRIBUTION ·{" "}
                {eligibleObservations.length.toLocaleString()} ELIGIBLE OUTCOMES
              </div>
              <svg
                className="probability-histogram"
                viewBox="0 0 720 100"
                role="img"
                aria-label={`Forecast probability histogram with ${binCount} equal-width bins and ${eligibleObservations.length} eligible outcomes`}
              >
                <line x1="56" x2="680" y1="76" y2="76" className="chart-grid" />
                {histogram.map((bin) => {
                  const width = 624 / binCount;
                  const height = (bin.count / visibleHistogramMax) * 58;
                  return (
                    <g key={bin.index}>
                      <rect
                        x={56 + bin.index * width + 1}
                        y={76 - height}
                        width={Math.max(1, width - 2)}
                        height={height}
                        className="histogram-bar"
                      >
                        <title>{`${(bin.index / binCount) * 100}–${((bin.index + 1) / binCount) * 100}% forecast · ${bin.count} outcomes`}</title>
                      </rect>
                    </g>
                  );
                })}
                <text x="56" y="94" className="chart-tick">
                  0%
                </text>
                <text x="680" y="94" textAnchor="end" className="chart-tick">
                  100%
                </text>
              </svg>
            </div>
            <div className="calibration-stats-grid">
              <div>
                <span>ELIGIBLE OUTCOMES</span>
                <b>{eligibleObservations.length.toLocaleString()}</b>
              </div>
              <div>
                <span>BRIER SCORE</span>
                <b>{brierScore?.toFixed(4) ?? "—"}</b>
              </div>
              <div>
                <span>EXPECTED CALIBRATION ERROR</span>
                <b>{ece?.toFixed(4) ?? "—"}</b>
              </div>
              <div>
                <span>MEAN SIGNED ERROR</span>
                <b>{meanSignedError?.toFixed(4) ?? "—"}</b>
              </div>
            </div>
            <div className="table-scroll calibration-bucket-table">
              <table>
                <caption>
                  Probability buckets; rows below the selected display minimum
                  are retained here and in overall scores.
                </caption>
                <thead>
                  <tr>
                    <th>Probability range</th>
                    <th>Mean forecast</th>
                    <th>Observed</th>
                    <th>Signed gap</th>
                    <th>Outcomes</th>
                    <th>Mean Brier</th>
                    <th>Confidence interval</th>
                    <th>Inspect</th>
                  </tr>
                </thead>
                <tbody>
                  {allBuckets.map((bucket) => (
                    <tr key={`${bucket.lower}-${bucket.upper}`}>
                      <td>
                        {(bucket.lower * 100).toFixed(1)}–
                        {(bucket.upper * 100).toFixed(1)}%
                      </td>
                      <td>{(bucket.mean_probability * 100).toFixed(2)}%</td>
                      <td>{(bucket.observed_rate * 100).toFixed(2)}%</td>
                      <td>{(bucket.signed_gap * 100).toFixed(2)} pp</td>
                      <td>{bucket.n}</td>
                      <td>{bucket.mean_brier_score.toFixed(4)}</td>
                      <td>
                        {(bucket.ci_low * 100).toFixed(1)}–
                        {(bucket.ci_high * 100).toFixed(1)}%
                      </td>
                      <td>
                        <button
                          type="button"
                          className="export-button"
                          onClick={() => setSelectedBucket(bucket)}
                        >
                          Inspect outcomes
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {selectedBucket && (
              <aside
                className="bucket-inspector"
                aria-labelledby="bucket-inspector-title"
              >
                <div>
                  <div className="section-kicker">PROBABILITY BUCKET</div>
                  <h3 id="bucket-inspector-title">
                    {(selectedBucket.lower * 100).toFixed(1)}–
                    {(selectedBucket.upper * 100).toFixed(1)}%
                  </h3>
                </div>
                <button
                  type="button"
                  className="export-button"
                  onClick={() => setSelectedBucket(null)}
                  aria-label="Close bucket inspector"
                >
                  Close
                </button>
                <dl>
                  <div>
                    <dt>Mean forecast</dt>
                    <dd>
                      {(selectedBucket.mean_probability * 100).toFixed(2)}%
                    </dd>
                  </div>
                  <div>
                    <dt>Observed frequency</dt>
                    <dd>{(selectedBucket.observed_rate * 100).toFixed(2)}%</dd>
                  </div>
                  <div>
                    <dt>Signed calibration gap</dt>
                    <dd>
                      {(selectedBucket.signed_gap * 100).toFixed(2)} percentage
                      points
                    </dd>
                  </div>
                  <div>
                    <dt>Outcome count</dt>
                    <dd>{selectedBucket.n}</dd>
                  </div>
                  <div>
                    <dt>Independent parent events</dt>
                    <dd>Unavailable in source metadata</dd>
                  </div>
                  <div>
                    <dt>{Math.round(confidence * 100)}% Wilson interval</dt>
                    <dd>
                      {(selectedBucket.ci_low * 100).toFixed(2)}–
                      {(selectedBucket.ci_high * 100).toFixed(2)}%
                    </dd>
                  </div>
                  <div>
                    <dt>Mean Brier score</dt>
                    <dd>{selectedBucket.mean_brier_score.toFixed(4)}</dd>
                  </div>
                </dl>
                <p>Underlying outcomes</p>
                <ul>
                  {selectedBucket.outcome_ids.slice(0, 30).map((outcomeId) => (
                    <li key={outcomeId}>
                      <Link href={`/markets/${outcomeId}`}>
                        Outcome {outcomeId}
                      </Link>
                    </li>
                  ))}
                </ul>
                {selectedBucket.outcome_ids.length > 30 && (
                  <p>
                    Showing 30 of {selectedBucket.outcome_ids.length} outcome
                    links.
                  </p>
                )}
                <button
                  type="button"
                  className="export-button"
                  onClick={() => downloadBucketObservations(selectedBucket)}
                >
                  ↓ Export this bucket as CSV
                </button>
              </aside>
            )}
            {observationResult?.key === observationKey &&
              observationResult.truncated && (
                <p className="calibration-caveat">
                  Interactive analysis is limited to 10,000 observations. This
                  cohort is larger, so its chart and bucket estimates are
                  withheld.
                </p>
              )}
            <p className="calibration-caveat">
              Source-verified binary settlements only. Confidence intervals are
              Wilson intervals over market outcomes; independent parent-event
              clustering is unavailable. The selected weighting is equal per
              outcome. Forecasts are retrospective and are not implementable
              trading signals.
            </p>
          </>
        ) : (
          <div className="research-state calibration-empty">
            <h2>
              {visibleSummary?.market_outcomes
                ? "Eligible cohort unavailable"
                : "No eligible observations at this horizon"}
            </h2>
            <p>
              {visibleSummary?.market_outcomes
                ? `The precomputed summary contains ${visibleSummary.market_outcomes} outcomes, but the underlying observations could not be loaded for interactive analysis.`
                : "Missing cohorts remain unscored; their coverage does not imply zero error."}
            </p>
          </div>
        )}
      </section>
      <section className="panel calibration-table-panel">
        <div className="panel-head">
          <div>
            <div className="section-kicker">HORIZON COVERAGE</div>
            <h2>Scores where observations exist</h2>
          </div>
          <div className="chart-export-actions">
            <a
              className="export-button"
              href={`${api}/api/v1/export?limit=10000&format=json&horizon_minutes=${selectedHorizon}&estimator=${encodeURIComponent(selectedEstimator)}&cohort=eligible`}
            >
              ↓ JSON
            </a>
            <a
              className="export-button"
              href={`${api}/api/v1/export?limit=10000&format=csv&horizon_minutes=${selectedHorizon}&estimator=${encodeURIComponent(selectedEstimator)}&cohort=eligible`}
            >
              ↓ CSV
            </a>
            <a
              className="export-button"
              href={`${api}/api/v1/export?limit=10000&format=parquet&horizon_minutes=${selectedHorizon}&estimator=${encodeURIComponent(selectedEstimator)}&cohort=eligible`}
            >
              ↓ Parquet
            </a>
          </div>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Forecast horizon</th>
                <th>Estimator</th>
                <th>Outcomes</th>
                <th>Brier score</th>
                <th>ECE</th>
                <th>Mean signed error</th>
              </tr>
            </thead>
            <tbody>
              {summaries.map((summary) => (
                <tr key={`${summary.estimator}-${summary.horizon_minutes}`}>
                  <td>{label(summary.horizon_minutes)}</td>
                  <td>{summary.estimator.replaceAll("_", " ")}</td>
                  <td>{summary.market_outcomes}</td>
                  <td>{summary.brier_score?.toFixed(4) ?? "—"}</td>
                  <td>{summary.ece?.toFixed(4) ?? "—"}</td>
                  <td>
                    {summary.mean_signed_calibration_error?.toFixed(4) ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function RecalibrationExplorer({ runs }: { runs: RecalibrationRun[] }) {
  const orderedRuns = [
    ...new Map(runs.map((run) => [run.run_id, run])).values(),
  ].sort(
    (a, b) =>
      (Date.parse(b.run_created_at_utc ?? "") || 0) -
      (Date.parse(a.run_created_at_utc ?? "") || 0),
  );
  const [selectedRunId, setSelectedRunId] = useState(
    orderedRuns[0]?.run_id ?? "",
  );
  const activeRunId = orderedRuns.some((run) => run.run_id === selectedRunId)
    ? selectedRunId
    : (orderedRuns[0]?.run_id ?? "");
  const selectedRuns = runs.filter((run) => run.run_id === activeRunId);
  const modelOrder = [
    "original",
    "expanding_base_rate",
    "logistic",
    "isotonic",
  ];
  const rows = selectedRuns
    .slice()
    .sort((a, b) => modelOrder.indexOf(a.model) - modelOrder.indexOf(b.model));
  const modelName = (model: string) =>
    ({
      original: "Original forecast",
      expanding_base_rate: "Expanding base rate",
      logistic: "Logistic recalibration",
      isotonic: "Isotonic regression",
    })[model] ?? model.replaceAll("_", " ");
  const metric = (value: number | null) =>
    value == null ? "—" : value.toFixed(4);
  const delta = (value: number | null) =>
    value == null ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(4)}`;
  const run = orderedRuns.find((item) => item.run_id === activeRunId);

  return (
    <section className="panel research-table-panel recalibration-panel">
      <div className="panel-head">
        <div>
          <div className="section-kicker">WALK-FORWARD TEST RESULTS</div>
          <h2>Out-of-sample model comparison</h2>
          <p>
            Each model is compared with the original forecast on that model’s
            exact test cohort.
          </p>
        </div>
        {orderedRuns.length > 1 && (
          <label className="horizon-select">
            Experiment history
            <select
              aria-label="Experiment history"
              value={activeRunId}
              onChange={(event) => setSelectedRunId(event.target.value)}
            >
              {orderedRuns.map((item) => (
                <option key={item.run_id} value={item.run_id}>
                  {item.run_created_at_utc
                    ? new Date(item.run_created_at_utc).toLocaleString()
                    : "Creation time unavailable"}{" "}
                  · {item.run_id}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {run && (
        <div className="recalibration-run-meta">
          <span>
            Run <b>{run.run_id}</b>
          </span>
          <span>
            Horizon <b>{run.horizon_minutes} min</b>
          </span>
          <span>
            Estimator <b>{run.estimator.replaceAll("_", " ")}</b>
          </span>
          <span>
            Test cutoffs{" "}
            <b>
              {new Date(run.test_cutoff_start_utc).toLocaleDateString()} –{" "}
              {new Date(run.test_cutoff_end_utc).toLocaleDateString()}
            </b>
          </span>
          <span>
            Revision <b>{run.dataset_revision.slice(0, 8)}</b>
          </span>
          <span>
            Method v<b>{run.methodology_version}</b>
          </span>
        </div>
      )}
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Model</th>
              <th>OOS outcomes</th>
              <th>Training outcomes</th>
              <th>Brier</th>
              <th>Original Brier · same cohort</th>
              <th>Δ Brier</th>
              <th>Log loss</th>
              <th>Original log loss · same cohort</th>
              <th>Δ log loss</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.model}>
                <td>{modelName(row.model)}</td>
                <td>{row.out_of_sample_outcomes}</td>
                <td>
                  {row.training_outcomes_min}–{row.training_outcomes_max}{" "}
                  <small>
                    (median {row.training_outcomes_median.toFixed(0)})
                  </small>
                </td>
                <td>{metric(row.brier_score)}</td>
                <td>{metric(row.original_brier_score_same_cohort)}</td>
                <td>{delta(row.brier_score_delta_vs_original)}</td>
                <td>{metric(row.log_loss)}</td>
                <td>{metric(row.original_log_loss_same_cohort)}</td>
                <td>{delta(row.log_loss_delta_vs_original)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="calibration-caveat">
        Negative score deltas mean lower loss than the original on the same
        outcomes. Isotonic regression can have fewer test outcomes because it
        starts only after its training minimum is met. Training uses labels
        settled before each UTC test day; same-day settlements are embargoed.
      </p>
      {run && (
        <details className="recalibration-config">
          <summary>Experiment configuration</summary>
          <pre>{JSON.stringify(run.configuration, null, 2)}</pre>
        </details>
      )}
    </section>
  );
}

function HorizonExplorer({ summaries }: { summaries: HorizonScore[] }) {
  const [cohort, setCohort] = useState<"available" | "matched">("available");
  const estimators = [...new Set(summaries.map((row) => row.estimator))].sort();
  const horizons = [
    ...new Set(summaries.map((row) => row.horizon_minutes)),
  ].sort((a, b) => a - b);
  const [estimator, setEstimator] = useState(
    estimators.includes("last_complement_normalized_execution")
      ? "last_complement_normalized_execution"
      : (estimators[0] ?? ""),
  );
  const [selectedHorizons, setSelectedHorizons] = useState<number[]>([
    240, 1440, 10080, 43200,
  ]);
  const [matchResult, setMatchResult] = useState<{
    key: string;
    rows: HorizonScore[];
    error?: string;
  } | null>(null);
  const [availableBucketResult, setAvailableBucketResult] = useState<{
    rows: HorizonScore[];
    error?: string;
  } | null>(null);
  const [activeBucket, setActiveBucket] = useState<number | null>(null);
  const [pinnedBucket, setPinnedBucket] = useState<number | null>(null);
  const horizonParameter = selectedHorizons
    .slice()
    .sort((a, b) => a - b)
    .join(",");
  const queryKey = `${estimator}|${horizonParameter}`;
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/metrics", { signal: controller.signal })
      .then(async (response) => {
        const payload = (await response.json()) as {
          data?: HorizonScore[];
          error?: { message?: string };
        };
        if (!response.ok)
          throw new Error(
            payload.error?.message ?? "Calibration bucket query failed.",
          );
        if (!controller.signal.aborted)
          setAvailableBucketResult({
            rows: Array.isArray(payload.data) ? payload.data : [],
          });
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setAvailableBucketResult({
            rows: [],
            error:
              reason instanceof Error
                ? reason.message
                : "Calibration bucket query failed.",
          });
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (cohort !== "matched" || selectedHorizons.length < 2 || !estimator)
      return;
    const controller = new AbortController();
    const api = "";
    const params = new URLSearchParams({
      cohort: "matched",
      horizons: horizonParameter,
      estimator,
    });
    fetch(`${api}/api/v1/horizons?${params}`, { signal: controller.signal })
      .then(async (response) => {
        const payload = (await response.json()) as {
          data?: HorizonScore[];
          error?: { message?: string };
        };
        if (!response.ok)
          throw new Error(
            payload.error?.message ?? "Matched cohort query failed.",
          );
        if (!controller.signal.aborted)
          setMatchResult({
            key: queryKey,
            rows: Array.isArray(payload.data) ? payload.data : [],
          });
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setMatchResult({
            key: queryKey,
            rows: [],
            error:
              reason instanceof Error
                ? reason.message
                : "Matched cohort query failed.",
          });
      });
    return () => controller.abort();
  }, [cohort, estimator, horizonParameter, queryKey, selectedHorizons.length]);
  const currentResult = matchResult?.key === queryKey ? matchResult : null;
  const matchedRows = currentResult?.rows ?? [];
  const loading =
    cohort === "matched" &&
    selectedHorizons.length >= 2 &&
    Boolean(estimator) &&
    currentResult === null;
  const error = currentResult?.error ?? null;
  const availableRows = summaries
    .filter((row) => row.estimator === estimator)
    .sort((a, b) => a.horizon_minutes - b.horizon_minutes);
  const rows = cohort === "available" ? availableRows : matchedRows;
  const scored = rows.filter((row) => row.brier_score != null);
  const maxScore =
    Math.max(0.05, ...scored.map((row) => row.brier_score ?? 0)) * 1.15;
  const x = (index: number) =>
    56 + (scored.length < 2 ? 0 : (index * 608) / (scored.length - 1));
  const y = (score: number) => 178 - (score / maxScore) * 142;
  const label = (minutes: number) =>
    minutes === 0
      ? "At settlement"
      : minutes < 60
        ? `${minutes}m`
        : minutes % 1440 === 0
          ? `${minutes / 1440}d`
          : `${minutes / 60}h`;
  const longLabel = (minutes: number) => {
    if (minutes === 0) return "At settlement";
    if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
    if (minutes % 1440 === 0) {
      const days = minutes / 1440;
      return `${days} day${days === 1 ? "" : "s"}`;
    }
    const hours = minutes / 60;
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  };
  const toggleHorizon = (minutes: number) =>
    setSelectedHorizons((current) =>
      current.includes(minutes)
        ? current.filter((value) => value !== minutes)
        : [...current, minutes],
    );
  const panelRows = selectedHorizons
    .slice()
    .sort((a, b) => a - b)
    .map((minutes) => {
      const summary = availableRows.find(
        (row) => row.horizon_minutes === minutes,
      );
      const matched = matchedRows.find(
        (row) => row.horizon_minutes === minutes,
      );
      const availableBucketRow = availableBucketResult?.rows.find(
        (row) => row.horizon_minutes === minutes && row.estimator === estimator,
      );
      const row = cohort === "matched" ? matched : summary;
      const buckets =
        cohort === "matched"
          ? (matched?.buckets ?? [])
          : (availableBucketRow?.buckets ?? []);
      const missing =
        cohort === "matched" ? 0 : (summary?.missing_observations ?? 0);
      const stale =
        cohort === "matched" ? 0 : (summary?.stale_observations ?? 0);
      const eligible =
        cohort === "matched"
          ? (row?.matched_outcome_count ?? row?.market_outcomes ?? 0)
          : (row?.market_outcomes ?? 0);
      const total =
        cohort === "matched" ? eligible : eligible + missing + stale;
      return {
        horizon: minutes,
        row,
        buckets,
        total,
        missing,
        stale,
        eligible,
      };
    });
  const maxBucketN = Math.max(
    1,
    ...panelRows.flatMap((panel) => panel.buckets.map((bucket) => bucket.n)),
  );
  const highlightedBucket = activeBucket ?? pinnedBucket;
  const colors = ["#72c9a8", "#79a9dc", "#d9ad6c", "#ce91ab"];
  const bucketIndex = (bucket: CalibrationBucket) =>
    Math.min(9, Math.floor(bucket.lower * 10));
  const calibrationTableRows = panelRows.flatMap((panel) =>
    panel.buckets.map((bucket) => ({ horizon: panel.horizon, bucket })),
  );
  const directionalRows = rows
    .slice()
    .sort((a, b) => a.horizon_minutes - b.horizon_minutes);
  const xDirectional = (index: number) =>
    directionalRows.length < 2
      ? 360
      : 56 + (index * 608) / (directionalRows.length - 1);
  const yDirectional = (value: number) => 176 - value * 138;
  const directionalSegments = (
    field: "directional_accuracy" | "directional_coverage",
  ) => {
    const segments: string[][] = [];
    let segment: string[] = [];
    directionalRows.forEach((row, index) => {
      const value = row[field];
      if (value == null) {
        if (segment.length > 0) segments.push(segment);
        segment = [];
      } else segment.push(`${xDirectional(index)},${yDirectional(value)}`);
    });
    if (segment.length > 0) segments.push(segment);
    return segments;
  };
  return (
    <>
      <section className="panel horizon-controls">
        <div className="panel-head">
          <div>
            <div className="section-kicker">COHORT DESIGN</div>
            <h2>Compare forecasts across settlement horizons</h2>
            <p>
              Matched mode uses the same outcome IDs at every selected horizon.
            </p>
          </div>
          <label className="horizon-select">
            Estimator
            <select
              value={estimator}
              onChange={(event) => setEstimator(event.target.value)}
            >
              {estimators.map((value) => (
                <option key={value} value={value}>
                  {value.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div
          className="cohort-switch"
          role="group"
          aria-label="Horizon cohort mode"
        >
          <button
            type="button"
            aria-pressed={cohort === "available"}
            onClick={() => setCohort("available")}
          >
            Available cohort
          </button>
          <button
            type="button"
            aria-pressed={cohort === "matched"}
            onClick={() => setCohort("matched")}
          >
            Matched cohort
          </button>
        </div>
        <fieldset className="horizon-options">
          <legend>
            {cohort === "matched"
              ? "Select at least two horizons for the same-outcome comparison"
              : "Select horizons to compare"}
          </legend>
          {horizons.map((minutes) => (
            <label key={minutes}>
              <input
                type="checkbox"
                checked={selectedHorizons.includes(minutes)}
                onChange={() => toggleHorizon(minutes)}
              />
              {label(minutes)}
            </label>
          ))}
        </fieldset>
        {cohort === "matched" && selectedHorizons.length < 2 && (
          <p className="export-error" role="status">
            Select at least two horizons to calculate a matched cohort.
          </p>
        )}
        {loading && (
          <p className="horizon-status" role="status">
            Calculating the shared outcome set…
          </p>
        )}
        {error && (
          <p className="export-error" role="alert">
            {error}
          </p>
        )}
      </section>
      <section className="panel horizon-results">
        <div className="panel-head">
          <div>
            <div className="section-kicker">BRIER SCORE BY HORIZON</div>
            <h2>
              {cohort === "matched"
                ? "Same outcomes at every selected horizon"
                : "All eligible outcomes at each horizon"}
            </h2>
            <p>
              {cohort === "matched"
                ? `${matchedRows[0]?.matched_outcome_count ?? 0} outcomes shared by ${selectedHorizons.length} horizons`
                : "Each horizon includes its own eligible outcome set."}
            </p>
          </div>
        </div>
        {scored.length > 0 && (
          <div className="horizon-chart-wrap">
            <svg
              className="horizon-chart"
              viewBox="0 0 720 220"
              role="img"
              aria-label={`Brier score by forecast horizon for the ${cohort} cohort`}
            >
              {[0, 0.5, 1].map((fraction) => (
                <g key={fraction}>
                  <line
                    x1="56"
                    x2="664"
                    y1={178 - fraction * 142}
                    y2={178 - fraction * 142}
                    className="chart-grid"
                  />
                  <text
                    x="45"
                    y={182 - fraction * 142}
                    textAnchor="end"
                    className="chart-tick"
                  >
                    {(maxScore * fraction).toFixed(3)}
                  </text>
                </g>
              ))}
              {scored.length > 1 && (
                <polyline
                  points={scored
                    .map(
                      (row, index) => `${x(index)},${y(row.brier_score ?? 0)}`,
                    )
                    .join(" ")}
                  fill="none"
                  className="horizon-line"
                />
              )}
              {scored.map((row, index) => (
                <g key={row.horizon_minutes}>
                  <circle
                    cx={x(index)}
                    cy={y(row.brier_score ?? 0)}
                    r="5"
                    className="chart-point"
                  >
                    <title>{`${label(row.horizon_minutes)} · Brier ${row.brier_score?.toFixed(4)} · ${row.market_outcomes} outcomes`}</title>
                  </circle>
                  <text
                    x={x(index)}
                    y="202"
                    textAnchor="middle"
                    className="chart-tick"
                  >
                    {label(row.horizon_minutes)}
                  </text>
                </g>
              ))}
            </svg>
          </div>
        )}
        {cohort === "matched" &&
          matchedRows[0]?.matched_outcome_count === 0 &&
          !loading && (
            <div className="research-state">
              <h2>No shared eligible outcomes</h2>
              <p>
                The selected horizons have no common outcomes under the current
                staleness and settlement-evidence rules.
              </p>
            </div>
          )}
        {cohort === "matched" &&
          matchedRows[0]?.matched_outcome_count != null &&
          matchedRows[0].matched_outcome_count < 30 &&
          matchedRows[0].matched_outcome_count > 0 && (
            <p className="calibration-caveat">
              Sparse matched sample. Estimates are descriptive and do not
              establish event-independent uncertainty.
            </p>
          )}
        {directionalRows.length > 0 && (
          <div className="directional-horizon-chart-wrap">
            <div className="directional-chart-heading">
              <div>
                <div className="section-kicker">
                  DIRECTIONAL ACCURACY AND COVERAGE
                </div>
                <h3>Non-tied forecast direction by horizon</h3>
                <p>
                  Exactly 50% forecasts are ties and excluded from accuracy;
                  coverage shows the share of eligible outcomes with a non-tied
                  forecast.
                </p>
              </div>
            </div>
            <svg
              className="directional-horizon-chart"
              viewBox="0 0 720 230"
              role="img"
              aria-label={`Directional accuracy and non-tied forecast coverage by horizon for the ${cohort} cohort`}
            >
              {[0, 0.5, 1].map((tick) => (
                <g key={tick}>
                  <line
                    x1="56"
                    x2="664"
                    y1={yDirectional(tick)}
                    y2={yDirectional(tick)}
                    className="horizon-mini-grid"
                  />
                  <text
                    x="45"
                    y={yDirectional(tick) + 3}
                    textAnchor="end"
                    className="horizon-mini-tick"
                  >
                    {tick.toFixed(1)}
                  </text>
                </g>
              ))}
              {directionalSegments("directional_accuracy").map(
                (segment, index) =>
                  segment.length > 1 && (
                    <polyline
                      key={`accuracy-${index}`}
                      points={segment.join(" ")}
                      className="directional-accuracy-line"
                    />
                  ),
              )}
              {directionalSegments("directional_coverage").map(
                (segment, index) =>
                  segment.length > 1 && (
                    <polyline
                      key={`coverage-${index}`}
                      points={segment.join(" ")}
                      className="directional-coverage-line"
                    />
                  ),
              )}
              {directionalRows.map((row, index) => (
                <g key={row.horizon_minutes}>
                  {row.directional_accuracy != null && (
                    <circle
                      cx={xDirectional(index)}
                      cy={yDirectional(row.directional_accuracy)}
                      r="4.5"
                      className="directional-accuracy-point"
                    >
                      <title>{`${label(row.horizon_minutes)} · directional accuracy ${(row.directional_accuracy * 100).toFixed(1)}% · ${row.directional_scored_count ?? 0} non-tied outcomes`}</title>
                    </circle>
                  )}
                  {row.directional_coverage != null && (
                    <circle
                      cx={xDirectional(index)}
                      cy={yDirectional(row.directional_coverage)}
                      r="4"
                      className="directional-coverage-point"
                    >
                      <title>{`${label(row.horizon_minutes)} · directional coverage ${(row.directional_coverage * 100).toFixed(1)}% · ${row.directional_scored_count ?? 0} non-tied outcomes of ${row.market_outcomes}`}</title>
                    </circle>
                  )}
                  <text
                    x={xDirectional(index)}
                    y="199"
                    textAnchor="middle"
                    className="horizon-mini-tick"
                  >
                    {label(row.horizon_minutes)}
                  </text>
                </g>
              ))}
              <text
                x="360"
                y="222"
                textAnchor="middle"
                className="horizon-mini-axis"
              >
                FORECAST HORIZON
              </text>
            </svg>
            <div className="horizon-mini-legend">
              <span>
                <i className="directional-accuracy-key" />
                Directional accuracy
              </span>
              <span>
                <i className="directional-coverage-key" />
                Non-tied forecast coverage
              </span>
            </div>
          </div>
        )}
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Horizon</th>
                <th>Cohort</th>
                <th>Outcomes</th>
                <th>Brier score</th>
                <th>Brier skill vs 50%</th>
                <th>ECE</th>
                <th>Directional accuracy</th>
                <th>Directional coverage</th>
                <th>Non-tied count</th>
                <th>Mean signed error</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.estimator}-${row.horizon_minutes}`}>
                  <td>{label(row.horizon_minutes)}</td>
                  <td>{cohort}</td>
                  <td>{row.market_outcomes}</td>
                  <td>{row.brier_score?.toFixed(4) ?? "—"}</td>
                  <td>{row.brier_skill_score_50?.toFixed(4) ?? "—"}</td>
                  <td>{row.ece?.toFixed(4) ?? "—"}</td>
                  <td>
                    {row.directional_accuracy == null
                      ? "—"
                      : `${(row.directional_accuracy * 100).toFixed(1)}%`}
                  </td>
                  <td>
                    {row.directional_coverage == null
                      ? "—"
                      : `${(row.directional_coverage * 100).toFixed(1)}%`}
                  </td>
                  <td>{row.directional_scored_count ?? "—"}</td>
                  <td>
                    {row.mean_signed_calibration_error?.toFixed(4) ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel horizon-multiples">
        <div className="panel-head">
          <div>
            <div className="section-kicker">CALIBRATION BY HORIZON</div>
            <h2>Same probability scale across settlement horizons</h2>
            <p>
              Each point is a populated equal-width probability bucket.
              Intervals are 95% Wilson intervals; blank panels indicate
              unavailable observations.
            </p>
          </div>
          <span className="horizon-cohort-tag">{cohort} cohort</span>
        </div>
        {availableBucketResult?.error && cohort === "available" && (
          <p className="export-error" role="alert">
            {availableBucketResult.error}
          </p>
        )}
        <div className="horizon-multiple-grid">
          {panelRows.map((panel, panelIndex) => {
            const color = colors[panelIndex % colors.length];
            const xPoint = (probability: number) => 43 + probability * 268;
            const yPoint = (probability: number) => 190 - probability * 154;
            const hasMatchedRow = cohort !== "matched" || Boolean(panel.row);
            return (
              <figure className="horizon-mini-panel" key={panel.horizon}>
                <figcaption>
                  <span
                    className="horizon-color-mark"
                    style={{ backgroundColor: color }}
                  />
                  <span>
                    <b>{longLabel(panel.horizon)}</b>
                    <small>
                      {panel.row?.brier_score == null
                        ? "Brier —"
                        : `Brier ${panel.row.brier_score.toFixed(4)}`}{" "}
                      ·{" "}
                      {panel.buckets.reduce((sum, bucket) => sum + bucket.n, 0)}{" "}
                      forecast rows in buckets
                    </small>
                  </span>
                </figcaption>
                <div className="horizon-mini-meta">
                  {cohort === "matched"
                    ? `${panel.eligible} matched outcomes`
                    : `${panel.eligible} / ${panel.total} with forecasts${panel.missing + panel.stale ? ` · ${panel.missing} missing · ${panel.stale} stale` : ""}`}
                </div>
                {cohort === "matched" && !hasMatchedRow ? (
                  <div className="horizon-mini-empty">
                    Select at least two horizons to calculate this matched
                    cohort.
                  </div>
                ) : cohort === "available" && availableBucketResult === null ? (
                  <div className="horizon-mini-empty" role="status">
                    Loading reliability buckets…
                  </div>
                ) : panel.buckets.length === 0 ? (
                  <div className="horizon-mini-empty">
                    No eligible forecast observations at this horizon.
                  </div>
                ) : (
                  <svg
                    className="horizon-mini-chart"
                    viewBox="0 0 360 244"
                    role="img"
                    aria-label={`${longLabel(panel.horizon)} reliability diagram, ${cohort} cohort, ${panel.eligible} outcomes`}
                  >
                    {[0, 0.5, 1].map((tick) => (
                      <g key={tick}>
                        <line
                          x1="43"
                          x2="311"
                          y1={yPoint(tick)}
                          y2={yPoint(tick)}
                          className="horizon-mini-grid"
                        />
                        <line
                          x1={xPoint(tick)}
                          x2={xPoint(tick)}
                          y1="36"
                          y2="190"
                          className="horizon-mini-grid"
                        />
                        <text
                          x="36"
                          y={yPoint(tick) + 3}
                          textAnchor="end"
                          className="horizon-mini-tick"
                        >
                          {Math.round(tick * 100)}
                        </text>
                        <text
                          x={xPoint(tick)}
                          y="207"
                          textAnchor="middle"
                          className="horizon-mini-tick"
                        >
                          {Math.round(tick * 100)}
                        </text>
                      </g>
                    ))}
                    <line
                      x1={xPoint(0)}
                      y1={yPoint(0)}
                      x2={xPoint(1)}
                      y2={yPoint(1)}
                      className="horizon-mini-perfect"
                    />
                    {panel.buckets.map((bucket) => {
                      const index = bucketIndex(bucket);
                      const active = highlightedBucket === index;
                      const radius = Math.max(
                        2.5,
                        Math.sqrt(bucket.n / maxBucketN) * 7,
                      );
                      return (
                        <g
                          key={bucket.lower}
                          className={
                            active
                              ? "horizon-mini-bin active"
                              : "horizon-mini-bin"
                          }
                        >
                          <line
                            x1={xPoint(bucket.mean_probability)}
                            x2={xPoint(bucket.mean_probability)}
                            y1={yPoint(bucket.ci_low)}
                            y2={yPoint(bucket.ci_high)}
                            stroke={color}
                            className="horizon-mini-interval"
                          />
                          <line
                            x1={xPoint(bucket.mean_probability) - 3}
                            x2={xPoint(bucket.mean_probability) + 3}
                            y1={yPoint(bucket.ci_low)}
                            y2={yPoint(bucket.ci_low)}
                            stroke={color}
                            className="horizon-mini-interval"
                          />
                          <line
                            x1={xPoint(bucket.mean_probability) - 3}
                            x2={xPoint(bucket.mean_probability) + 3}
                            y1={yPoint(bucket.ci_high)}
                            y2={yPoint(bucket.ci_high)}
                            stroke={color}
                            className="horizon-mini-interval"
                          />
                          <circle
                            cx={xPoint(bucket.mean_probability)}
                            cy={yPoint(bucket.observed_rate)}
                            r={radius}
                            fill={color}
                            className="horizon-mini-point"
                            tabIndex={0}
                            role="button"
                            aria-pressed={pinnedBucket === index}
                            aria-label={`${longLabel(panel.horizon)}, probability ${Math.round(bucket.lower * 100)} to ${Math.round(bucket.upper * 100)} percent, mean forecast ${(bucket.mean_probability * 100).toFixed(1)} percent, observed ${(bucket.observed_rate * 100).toFixed(1)} percent, 95 percent interval ${(bucket.ci_low * 100).toFixed(1)} to ${(bucket.ci_high * 100).toFixed(1)} percent, ${bucket.n} outcomes`}
                            onPointerEnter={() => setActiveBucket(index)}
                            onPointerLeave={() =>
                              setActiveBucket((current) =>
                                current === index ? null : current,
                              )
                            }
                            onFocus={() => setActiveBucket(index)}
                            onBlur={() =>
                              setActiveBucket((current) =>
                                current === index ? null : current,
                              )
                            }
                            onClick={() =>
                              setPinnedBucket((current) =>
                                current === index ? null : index,
                              )
                            }
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                setPinnedBucket((current) =>
                                  current === index ? null : index,
                                );
                              }
                            }}
                          >
                            <title>{`${longLabel(panel.horizon)} · ${Math.round(bucket.lower * 100)}–${Math.round(bucket.upper * 100)}% · forecast ${(bucket.mean_probability * 100).toFixed(1)}% · observed ${(bucket.observed_rate * 100).toFixed(1)}% · n=${bucket.n}`}</title>
                          </circle>
                        </g>
                      );
                    })}
                    <text
                      x="177"
                      y="231"
                      textAnchor="middle"
                      className="horizon-mini-axis"
                    >
                      MEAN FORECAST PROBABILITY (%)
                    </text>
                    <text
                      x="12"
                      y="114"
                      textAnchor="middle"
                      className="horizon-mini-axis"
                      transform="rotate(-90 12 114)"
                    >
                      OBSERVED YES (%)
                    </text>
                  </svg>
                )}
              </figure>
            );
          })}
        </div>
        <div className="horizon-mini-legend">
          <span>
            <i className="horizon-perfect-key" />
            Perfect calibration
          </span>
          <span>
            <i className="horizon-interval-key" />
            95% Wilson interval
          </span>
          <span>Bubble area scales with bucket count</span>
          <span>
            Focus or select a point to highlight the same probability bucket in
            every panel.
          </span>
        </div>
        {calibrationTableRows.length > 0 && (
          <details className="horizon-bucket-details">
            <summary>View calibration buckets as a table</summary>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Horizon</th>
                    <th>Probability range</th>
                    <th>Mean forecast</th>
                    <th>Observed YES</th>
                    <th>95% Wilson interval</th>
                    <th>Outcomes</th>
                  </tr>
                </thead>
                <tbody>
                  {calibrationTableRows.map(({ horizon, bucket }) => (
                    <tr key={`${horizon}-${bucket.lower}`}>
                      <td>{longLabel(horizon)}</td>
                      <td>
                        {(bucket.lower * 100).toFixed(0)}–
                        {(bucket.upper * 100).toFixed(0)}%
                      </td>
                      <td>{(bucket.mean_probability * 100).toFixed(1)}%</td>
                      <td>{(bucket.observed_rate * 100).toFixed(1)}%</td>
                      <td>
                        {(bucket.ci_low * 100).toFixed(1)}–
                        {(bucket.ci_high * 100).toFixed(1)}%
                      </td>
                      <td>{bucket.n}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </section>
      <section className="panel horizon-freshness">
        <div className="panel-head">
          <div>
            <div className="section-kicker">OBSERVATION FRESHNESS</div>
            <h2>Forecast age by horizon</h2>
            <p>
              Age from the forecast cutoff to its source observation, among
              eligible labeled outcomes. Lower values indicate a more recent
              observed print.
            </p>
          </div>
          <span className="horizon-cohort-tag">{cohort} cohort</span>
        </div>
        {(() => {
          const points = panelRows
            .filter(
              (panel) =>
                panel.row &&
                panel.row.staleness_p50 != null &&
                panel.row.staleness_p90 != null,
            )
            .map((panel) => ({
              horizon: panel.horizon,
              n: panel.row?.staleness_count ?? 0,
              p50: (panel.row?.staleness_p50 ?? 0) / 60_000_000,
              p90: (panel.row?.staleness_p90 ?? 0) / 60_000_000,
            }));
          if (!points.length)
            return (
              <div className="horizon-mini-empty">
                No eligible forecast ages are available for the selected
                horizons and cohort.
              </div>
            );
          const maxAge = Math.max(
            1,
            Math.ceil(Math.max(...points.map((point) => point.p90)) * 1.1),
          );
          const xAge = (index: number) =>
            points.length === 1
              ? 360
              : 60 + (index * 600) / (points.length - 1);
          const yAge = (minutes: number) => 166 - (minutes / maxAge) * 130;
          return (
            <>
              <div className="horizon-freshness-chart-wrap">
                <svg
                  className="horizon-freshness-chart"
                  viewBox="0 0 720 226"
                  role="img"
                  aria-label={`Forecast age distribution by horizon for the ${cohort} cohort, showing median and 90th percentile in minutes`}
                >
                  {[0, 0.5, 1].map((fraction) => (
                    <g key={fraction}>
                      <line
                        x1="60"
                        x2="660"
                        y1={166 - fraction * 130}
                        y2={166 - fraction * 130}
                        className="horizon-mini-grid"
                      />
                      <text
                        x="49"
                        y={170 - fraction * 130}
                        textAnchor="end"
                        className="horizon-mini-tick"
                      >
                        {(maxAge * fraction).toFixed(maxAge < 10 ? 1 : 0)}
                      </text>
                    </g>
                  ))}
                  {points.length > 1 && (
                    <>
                      <polyline
                        points={points
                          .map(
                            (point, index) =>
                              `${xAge(index)},${yAge(point.p50)}`,
                          )
                          .join(" ")}
                        className="freshness-p50-line"
                      />
                      <polyline
                        points={points
                          .map(
                            (point, index) =>
                              `${xAge(index)},${yAge(point.p90)}`,
                          )
                          .join(" ")}
                        className="freshness-p90-line"
                      />
                    </>
                  )}
                  {points.map((point, index) => (
                    <g key={point.horizon}>
                      <line
                        x1={xAge(index)}
                        x2={xAge(index)}
                        y1={yAge(point.p50)}
                        y2={yAge(point.p90)}
                        className="freshness-range"
                      />
                      <circle
                        cx={xAge(index)}
                        cy={yAge(point.p50)}
                        r="4"
                        className="freshness-p50-point"
                      >
                        <title>{`${longLabel(point.horizon)} · median ${point.p50.toFixed(2)} minutes · ${point.n} observations`}</title>
                      </circle>
                      <circle
                        cx={xAge(index)}
                        cy={yAge(point.p90)}
                        r="4"
                        className="freshness-p90-point"
                      >
                        <title>{`${longLabel(point.horizon)} · 90th percentile ${point.p90.toFixed(2)} minutes · ${point.n} observations`}</title>
                      </circle>
                      <text
                        x={xAge(index)}
                        y="188"
                        textAnchor="middle"
                        className="horizon-mini-tick"
                      >
                        {label(point.horizon)}
                      </text>
                      <text
                        x={xAge(index)}
                        y="207"
                        textAnchor="middle"
                        className="freshness-count"
                      >
                        n={point.n}
                      </text>
                    </g>
                  ))}
                  <text
                    x="360"
                    y="224"
                    textAnchor="middle"
                    className="horizon-mini-axis"
                  >
                    AGE AT CUTOFF (MINUTES)
                  </text>
                </svg>
              </div>
              <div className="horizon-mini-legend">
                <span>
                  <i className="freshness-p50-key" />
                  Median age
                </span>
                <span>
                  <i className="freshness-p90-key" />
                  90th percentile age
                </span>
                <span>
                  Age is measured from the source observation timestamp to the
                  eligible forecast cutoff.
                </span>
              </div>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Horizon</th>
                      <th>Eligible outcomes with age</th>
                      <th>Median age</th>
                      <th>90th percentile age</th>
                    </tr>
                  </thead>
                  <tbody>
                    {points.map((point) => (
                      <tr key={point.horizon}>
                        <td>{longLabel(point.horizon)}</td>
                        <td>{point.n}</td>
                        <td>{point.p50.toFixed(2)} min</td>
                        <td>{point.p90.toFixed(2)} min</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          );
        })()}
      </section>
    </>
  );
}

function MarketDetailExplorer({
  marketId,
  detail,
}: {
  marketId: string;
  detail: Record<string, unknown>;
}) {
  const [data, setData] = useState<{
    prices: MarketPricePoint[];
    forecasts: MarketForecast[];
    settlement: MarketSettlement | null;
    evidence: SettlementEvidence[];
    loading: boolean;
    error: string | null;
  }>({
    prices: [],
    forecasts: [],
    settlement: null,
    evidence: [],
    loading: true,
    error: null,
  });
  useEffect(() => {
    const controller = new AbortController();
    const base = `/api/v1/markets/${encodeURIComponent(marketId)}`;
    const read = async (path: string) => {
      const response = await fetch(path, { signal: controller.signal });
      const payload = (await response.json()) as Payload;
      if (!response.ok || payload.error)
        throw new Error(
          payload.error?.message ?? `Request failed (${response.status}).`,
        );
      return payload.data;
    };
    Promise.allSettled([
      read(`${base}/prices?limit=5000`),
      read(`${base}/forecasts`),
      read(`${base}/settlement`),
      read(`${base}/settlement/evidence`),
    ]).then((results) => {
      if (controller.signal.aborted) return;
      const value = (index: number) =>
        results[index].status === "fulfilled" ? results[index].value : null;
      const errors = results.flatMap((result) =>
        result.status === "rejected"
          ? [
              result.reason instanceof Error
                ? result.reason.message
                : "One market detail request failed.",
            ]
          : [],
      );
      setData({
        prices: Array.isArray(value(0)) ? (value(0) as MarketPricePoint[]) : [],
        forecasts: Array.isArray(value(1))
          ? (value(1) as MarketForecast[])
          : [],
        settlement:
          value(2) && typeof value(2) === "object"
            ? (value(2) as MarketSettlement)
            : null,
        evidence: Array.isArray(value(3))
          ? (value(3) as SettlementEvidence[])
          : [],
        loading: false,
        error:
          errors.length === 4
            ? errors[0]
            : errors.length
              ? "Some market evidence could not be loaded; available sections are shown."
              : null,
      });
    });
    return () => controller.abort();
  }, [marketId]);

  const prices = data.prices
    .filter(
      (point) =>
        Number.isFinite(point.affirmative_probability) &&
        Number.isFinite(Date.parse(point.observed_at)),
    )
    .sort((a, b) => Date.parse(a.observed_at) - Date.parse(b.observed_at));
  const forecasts = data.forecasts.filter(
    (row) =>
      row.affirmative_probability != null &&
      Number.isFinite(Date.parse(row.cutoff)),
  );
  const maxPoints = 1200;
  const pointStep = Math.max(1, Math.ceil(prices.length / maxPoints));
  const visiblePrices = prices.filter((_, index) => index % pointStep === 0);
  const times = [
    ...prices.map((point) => Date.parse(point.observed_at)),
    ...forecasts.map((row) => Date.parse(row.cutoff)),
  ].filter(Number.isFinite);
  const settlementTime = data.settlement?.settlement_time
    ? Date.parse(data.settlement.settlement_time)
    : NaN;
  if (Number.isFinite(settlementTime)) times.push(settlementTime);
  const minTime = Math.min(...times);
  const maxTime = Math.max(...times);
  const x = (timestamp: number) =>
    56 +
    (maxTime > minTime
      ? ((timestamp - minTime) / (maxTime - minTime)) * 864
      : 432);
  const y = (probability: number) =>
    270 - Math.max(0, Math.min(1, probability)) * 230;
  const identity = String(detail.market_name ?? `Outcome #${marketId}`);
  const observedTokens = Array.isArray(detail.observed_tokens)
    ? detail.observed_tokens.map(String).join(", ")
    : "—";
  const formatDate = (value: string | null | undefined) =>
    value && Number.isFinite(Date.parse(value))
      ? new Date(value).toLocaleString()
      : "—";
  const label = data.settlement?.settlement_label;
  const outcomeLabel =
    label === 1 ? "YES" : label === 0 ? "NO" : "Not verified as binary";
  const individualBrier = (forecast: MarketForecast) =>
    label == null || forecast.affirmative_probability == null
      ? null
      : (forecast.affirmative_probability - label) ** 2;

  return (
    <>
      <section className="market-detail-summary">
        <div className="panel market-identity">
          <div className="section-kicker">VERIFIED OUTCOME IDENTITY</div>
          <h2>{identity}</h2>
          <dl>
            <div>
              <dt>Outcome identifier</dt>
              <dd>#{marketId}</dd>
            </div>
            <div>
              <dt>Observed outcome tokens</dt>
              <dd>{observedTokens}</dd>
            </div>
            <div>
              <dt>Token encoding</dt>
              <dd>{String(detail.identity_status ?? "Unknown")}</dd>
            </div>
            <div>
              <dt>Metadata source</dt>
              <dd>{String(detail.metadata_source ?? "Unavailable")}</dd>
            </div>
            <div>
              <dt>Observed period</dt>
              <dd>
                {formatDate(String(detail.first_observed_timestamp ?? ""))} –{" "}
                {formatDate(String(detail.last_observed_timestamp ?? ""))}
              </dd>
            </div>
            <div>
              <dt>Event relationship</dt>
              <dd>
                {detail.question_id
                  ? String(detail.question_id)
                  : "Unavailable in source metadata"}
              </dd>
            </div>
          </dl>
        </div>
        <div className="panel market-settlement-summary">
          <div className="section-kicker">CANONICAL SETTLEMENT</div>
          <h2>{outcomeLabel}</h2>
          {data.settlement ? (
            <>
              <p className="settlement-status">
                {data.settlement.status.replaceAll("_", " ")}
              </p>
              <dl>
                <div>
                  <dt>Settlement time</dt>
                  <dd>{formatDate(data.settlement.settlement_time)}</dd>
                </div>
                <div>
                  <dt>Paired payout</dt>
                  <dd>
                    {data.settlement.payout_min == null ||
                    data.settlement.payout_min_no == null
                      ? "Unavailable"
                      : `YES ${data.settlement.payout_min} · NO ${data.settlement.payout_min_no}`}
                  </dd>
                </div>
                <div>
                  <dt>Source records</dt>
                  <dd>{data.settlement.source_row_count.toLocaleString()}</dd>
                </div>
              </dl>
            </>
          ) : (
            <p>
              Settlement evidence is unavailable for this outcome in the
              acquired source snapshot.
            </p>
          )}
        </div>
      </section>
      {data.error && (
        <p className="market-detail-notice" role="status">
          {data.error}
        </p>
      )}
      <section className="panel market-price-panel">
        <div className="panel-head">
          <div>
            <div className="section-kicker">OBSERVED PRICE HISTORY</div>
            <h2>Affirmative probability by source timestamp</h2>
            <p>
              Observed executions and completed one-minute candle closes. Points
              are shown without interpolation across missing times.
            </p>
          </div>
          <span className="market-point-count">
            {prices.length.toLocaleString()} observations
          </span>
        </div>
        {data.loading ? (
          <div className="research-state">
            <h2>Loading outcome evidence</h2>
            <p>Reading price history, forecasts, and settlement records…</p>
          </div>
        ) : prices.length ? (
          <div className="market-chart-scroll">
            <svg
              className="market-price-chart"
              viewBox="0 0 920 320"
              role="img"
              aria-label={`Affirmative probability observations for outcome ${marketId}`}
            >
              {[0, 0.25, 0.5, 0.75, 1].map((tick) => (
                <g key={tick}>
                  <line
                    x1="56"
                    x2="920"
                    y1={y(tick)}
                    y2={y(tick)}
                    className="chart-grid"
                  />
                  <text
                    x="46"
                    y={y(tick) + 4}
                    textAnchor="end"
                    className="chart-tick"
                  >
                    {Math.round(tick * 100)}%
                  </text>
                </g>
              ))}
              {visiblePrices.map((point) => (
                <circle
                  key={`${point.source_kind}-${point.coin}-${point.observed_at}-${point.source_record_id ?? "candle"}`}
                  cx={x(Date.parse(point.observed_at))}
                  cy={y(point.affirmative_probability)}
                  r={point.source_kind === "candle_close" ? 2.5 : 3.2}
                  className={
                    point.source_kind === "candle_close"
                      ? "market-candle-point"
                      : "market-execution-point"
                  }
                >
                  <title>{`${point.source_kind.replaceAll("_", " ")} · ${point.outcome_side} token ${point.side_price.toFixed(4)} · affirmative ${point.affirmative_probability.toFixed(4)} · ${formatDate(point.observed_at)}${point.volume != null ? ` · candle volume ${point.volume}` : point.quantity != null ? ` · execution size ${point.quantity}` : ""}`}</title>
                </circle>
              ))}
              {forecasts.map((row) => (
                <path
                  key={`${row.estimator}-${row.horizon_minutes}`}
                  d={`M ${x(Date.parse(row.cutoff))} ${y(row.affirmative_probability ?? 0) - 4} l 4 4 -4 4 -4 -4 Z`}
                  className="market-forecast-point"
                >
                  <title>{`${row.estimator.replaceAll("_", " ")} · ${row.horizon_minutes} min cutoff · p ${row.affirmative_probability?.toFixed(4)} · ${formatDate(row.cutoff)}`}</title>
                </path>
              ))}
              {Number.isFinite(settlementTime) && (
                <line
                  x1={x(settlementTime)}
                  x2={x(settlementTime)}
                  y1="32"
                  y2="276"
                  className="market-settlement-marker"
                />
              )}
              <text x="56" y="302" className="chart-tick">
                {formatDate(new Date(minTime).toISOString())}
              </text>
              <text x="920" y="302" textAnchor="end" className="chart-tick">
                {formatDate(new Date(maxTime).toISOString())}
              </text>
            </svg>
            <div className="market-chart-legend">
              <span>
                <i className="market-legend-execution" />
                Execution
              </span>
              <span>
                <i className="market-legend-candle" />
                Candle close
              </span>
              <span>
                <i className="market-legend-forecast" />
                Forecast cutoff
              </span>
              <span>
                <i className="market-legend-settlement" />
                Settlement
              </span>
            </div>
          </div>
        ) : (
          <div className="research-state">
            <h2>No eligible price observations</h2>
            <p>
              The warehouse has no recorded executions or outcome candles for
              this identifier.
            </p>
          </div>
        )}
      </section>
      <section className="panel market-forecast-panel">
        <div className="panel-head">
          <div>
            <div className="section-kicker">POINT-IN-TIME FORECAST AUDIT</div>
            <h2>Forecast accuracy by horizon and estimator</h2>
            <p>
              Individual Brier loss is shown only when a verified binary
              settlement label exists.
            </p>
          </div>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Horizon</th>
                <th>Estimator</th>
                <th>Cutoff</th>
                <th>Observation</th>
                <th>Affirmative probability</th>
                <th>Age</th>
                <th>Outcome</th>
                <th>Brier loss</th>
                <th>Eligibility</th>
                <th>Source record</th>
              </tr>
            </thead>
            <tbody>
              {data.forecasts.map((row) => (
                <tr key={`${row.estimator}-${row.horizon_minutes}`}>
                  <td>{row.horizon_minutes.toLocaleString()} min</td>
                  <td>{row.estimator.replaceAll("_", " ")}</td>
                  <td>{formatDate(row.cutoff)}</td>
                  <td>{formatDate(row.observation_timestamp)}</td>
                  <td>{row.affirmative_probability?.toFixed(4) ?? "—"}</td>
                  <td>
                    {row.staleness == null
                      ? "—"
                      : `${(row.staleness / 1_000_000).toFixed(1)} sec`}
                  </td>
                  <td>
                    {row.settlement_label == null
                      ? outcomeLabel
                      : row.settlement_label === 1
                        ? "YES"
                        : "NO"}
                  </td>
                  <td>{individualBrier(row)?.toFixed(4) ?? "—"}</td>
                  <td>{row.eligibility_status.replaceAll("_", " ")}</td>
                  <td>{row.source_record_id ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data.forecasts.length && !data.loading && (
          <p className="market-detail-empty">
            No forecast observations are stored for this outcome.
          </p>
        )}
      </section>
      <section className="panel market-evidence-panel">
        <div className="panel-head">
          <div>
            <div className="section-kicker">SETTLEMENT EVIDENCE TIMELINE</div>
            <h2>Source payout records and validation</h2>
            <p>
              Repeated holder rows are grouped by side, payout, timestamp,
              token, and transaction. Wallet addresses are not returned.
            </p>
          </div>
        </div>
        {data.settlement && (
          <div className="settlement-validation">
            <span className="evidence-status">
              {data.settlement.status.replaceAll("_", " ")}
            </span>
            <p>
              {data.settlement.validation_summary ||
                "No validation details were recorded."}
            </p>
            <small>{data.settlement.evidence_source}</small>
          </div>
        )}
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Outcome side</th>
                <th>Token</th>
                <th>Payout</th>
                <th>Grouped source rows</th>
                <th>Transaction</th>
                <th>Trade ID examples</th>
                <th>Source revision</th>
              </tr>
            </thead>
            <tbody>
              {data.evidence.map((row, index) => (
                <tr
                  key={`${row.tx_hash}-${row.outcome_side}-${row.payout}-${index}`}
                >
                  <td>{formatDate(row.event_timestamp)}</td>
                  <td>{row.outcome_side}</td>
                  <td>{row.coin}</td>
                  <td>{row.payout.toFixed(4)}</td>
                  <td>{row.source_rows.toLocaleString()}</td>
                  <td>
                    <code>{row.tx_hash}</code>
                  </td>
                  <td>{row.sample_trade_ids.join(", ") || "—"}</td>
                  <td>
                    <code>{row.source_revision.slice(0, 12)}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data.evidence.length && !data.loading && (
          <p className="market-detail-empty">
            No raw settlement records were returned for this outcome.
          </p>
        )}
      </section>
    </>
  );
}

function MarketExplorer({
  records,
  datasetRevision,
  methodologyVersion,
}: {
  records: MarketRecord[];
  datasetRevision: string;
  methodologyVersion: string;
}) {
  const query = useSyncExternalStore(
    subscribeToResearchFilters,
    getResearchFilterQuery,
    getServerResearchFilterQuery,
  );
  const params = new URLSearchParams(query);
  const search = params.get("q") ?? "";
  const requestedStatus = params.get("status") ?? "all";
  const status = [
    "all",
    "verified_source_binary",
    "insufficient_evidence",
    "unresolved",
    "conflicting",
  ].includes(requestedStatus)
    ? requestedStatus
    : "all";
  const requestedSort = params.get("sort") ?? "outcome_asc";
  const sort = [
    "outcome_asc",
    "settlement_newest",
    "brier_asc",
    "trades_desc",
  ].includes(requestedSort)
    ? requestedSort
    : "outcome_asc";
  const page = Math.max(
    0,
    (Number.parseInt(params.get("page") ?? "1", 10) || 1) - 1,
  );
  const pageSize = 25;
  const updateFilters = (updates: Record<string, string | null>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(updates)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    const nextQuery = next.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ""}${window.location.hash}`,
    );
    window.dispatchEvent(new Event(RESEARCH_FILTER_EVENT));
  };
  const normalized = search.trim().toLocaleLowerCase();
  const filtered = records
    .filter((record) => {
      const settlementStatus = record.settlement_status ?? "unresolved";
      const matchesStatus = status === "all" || settlementStatus === status;
      const text = [
        record.market_id,
        record.market_name,
        ...(record.observed_tokens ?? []),
        record.identity_status,
        settlementStatus,
      ]
        .join(" ")
        .toLocaleLowerCase();
      return matchesStatus && (!normalized || text.includes(normalized));
    })
    .sort((a, b) => {
      if (sort === "settlement_newest")
        return (
          (Date.parse(b.settlement_time ?? "") || 0) -
          (Date.parse(a.settlement_time ?? "") || 0)
        );
      if (sort === "brier_asc")
        return (
          (a.individual_brier_loss ?? Infinity) -
            (b.individual_brier_loss ?? Infinity) || a.market_id - b.market_id
        );
      if (sort === "trades_desc")
        return (
          b.pre_cutoff_trade_count - a.pre_cutoff_trade_count ||
          a.market_id - b.market_id
        );
      return a.market_id - b.market_id;
    });
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pageCount - 1);
  const rows = filtered.slice(
    currentPage * pageSize,
    (currentPage + 1) * pageSize,
  );
  const formatDate = (value: string | null) =>
    value && Number.isFinite(Date.parse(value))
      ? new Date(value).toLocaleString()
      : "—";
  const csvCell = (value: unknown) =>
    `"${String(value ?? "").replaceAll('"', '""')}"`;
  const downloadCsv = () => {
    const generated = new Date().toISOString();
    const headers = [
      "outcome_id",
      "market_name",
      "observed_tokens",
      "identity_status",
      "settlement_status",
      "settlement_label",
      "settlement_time",
      "forecast_horizon_minutes",
      "forecast_probability",
      "forecast_cutoff",
      "forecast_timestamp",
      "forecast_staleness_microseconds",
      "pre_cutoff_trade_count",
      "individual_brier_loss",
      "classification_correct",
      "dataset_revision",
      "methodology_version",
      "generated_at_utc",
    ];
    const body = filtered.map((row) =>
      [
        row.market_id,
        row.market_name,
        row.observed_tokens.join("|"),
        row.identity_status,
        row.settlement_status,
        row.settlement_label === 1
          ? "YES"
          : row.settlement_label === 0
            ? "NO"
            : null,
        row.settlement_time,
        60,
        row.forecast_probability,
        row.forecast_cutoff,
        row.forecast_timestamp,
        row.forecast_staleness,
        row.pre_cutoff_trade_count,
        row.individual_brier_loss,
        row.classification_correct,
        datasetRevision,
        methodologyVersion,
        generated,
      ]
        .map(csvCell)
        .join(","),
    );
    const url = URL.createObjectURL(
      new Blob(
        [[headers.map(csvCell).join(","), ...body].join("\r\n") + "\r\n"],
        { type: "text/csv;charset=utf-8" },
      ),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `hip4-outcomes-${datasetRevision.slice(0, 8)}.csv`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <section className="panel market-explorer-panel">
      <div className="panel-head">
        <div>
          <div className="section-kicker">OUTCOME REGISTRY</div>
          <h2>Searchable settlement and forecast records</h2>
          <p>
            Probability and individual loss use the 60-minute last
            complement-normalized execution when eligible. Individual outcomes
            are not market-level calibration estimates.
          </p>
        </div>
        <button
          type="button"
          className="export-button market-csv-button"
          onClick={downloadCsv}
        >
          ↓ Export filtered CSV
        </button>
      </div>
      <div className="market-explorer-controls">
        <label>
          Search outcomes
          <input
            type="search"
            value={search}
            onChange={(event) =>
              updateFilters({ q: event.target.value || null, page: null })
            }
            placeholder="Outcome ID, token, or settlement status"
          />
        </label>
        <label>
          Settlement status
          <select
            value={status}
            onChange={(event) =>
              updateFilters({
                status:
                  event.target.value === "all" ? null : event.target.value,
                page: null,
              })
            }
          >
            <option value="all">All statuses</option>
            <option value="verified_source_binary">
              Verified source binary
            </option>
            <option value="insufficient_evidence">Insufficient evidence</option>
            <option value="unresolved">Unresolved or unavailable</option>
            <option value="conflicting">Conflicting</option>
          </select>
        </label>
        <label>
          Sort by
          <select
            value={sort}
            onChange={(event) =>
              updateFilters({
                sort:
                  event.target.value === "outcome_asc"
                    ? null
                    : event.target.value,
                page: null,
              })
            }
          >
            <option value="outcome_asc">Outcome ID</option>
            <option value="settlement_newest">Settlement time</option>
            <option value="brier_asc">Individual Brier loss</option>
            <option value="trades_desc">Pre-cutoff trade count</option>
          </select>
        </label>
      </div>
      <div className="market-explorer-result-meta">
        <span>{filtered.length.toLocaleString()} matching outcomes</span>
        <span>Filter and sort state is reflected in the page URL</span>
      </div>
      {rows.length ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Outcome</th>
                <th>Observed tokens</th>
                <th>Settlement status</th>
                <th>Result</th>
                <th>Settlement time</th>
                <th>60m forecast</th>
                <th>Forecast cutoff</th>
                <th>Age</th>
                <th>Pre-cutoff trades</th>
                <th>Individual Brier</th>
                <th>Classification</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.market_id}>
                  <td>
                    <Link href={`/markets/${row.market_id}`}>
                      #{row.market_id}
                    </Link>
                  </td>
                  <td>{row.observed_tokens.join(", ") || "—"}</td>
                  <td>
                    {(row.settlement_status ?? "unresolved").replaceAll(
                      "_",
                      " ",
                    )}
                  </td>
                  <td>
                    {row.settlement_label === 1
                      ? "YES"
                      : row.settlement_label === 0
                        ? "NO"
                        : "—"}
                  </td>
                  <td>{formatDate(row.settlement_time)}</td>
                  <td>{row.forecast_probability?.toFixed(4) ?? "—"}</td>
                  <td>{formatDate(row.forecast_cutoff)}</td>
                  <td>
                    {row.forecast_staleness == null
                      ? "—"
                      : `${(row.forecast_staleness / 1_000_000).toFixed(1)} sec`}
                  </td>
                  <td>{row.pre_cutoff_trade_count.toLocaleString()}</td>
                  <td>{row.individual_brier_loss?.toFixed(4) ?? "—"}</td>
                  <td>
                    {row.classification_correct == null
                      ? "—"
                      : row.classification_correct
                        ? "Correct"
                        : "Incorrect"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="research-state">
          <h2>No outcomes match these filters</h2>
          <p>Clear the search or select a different settlement status.</p>
        </div>
      )}
      <nav className="market-pagination" aria-label="Outcome pages">
        <span>
          Page {currentPage + 1} of {pageCount}
        </span>
        <div>
          <button
            type="button"
            disabled={currentPage === 0}
            onClick={() =>
              updateFilters({
                page: currentPage > 1 ? String(currentPage) : null,
              })
            }
          >
            Previous
          </button>
          <button
            type="button"
            disabled={currentPage + 1 >= pageCount}
            onClick={() => updateFilters({ page: String(currentPage + 2) })}
          >
            Next
          </button>
        </div>
      </nav>
    </section>
  );
}

function SettlementHistoryExplorer({
  records,
  datasetRevision,
  methodologyVersion,
}: {
  records: SettlementRecord[];
  datasetRevision: string;
  methodologyVersion: string;
}) {
  const query = useSyncExternalStore(
    subscribeToResearchFilters,
    getResearchFilterQuery,
    getServerResearchFilterQuery,
  );
  const params = new URLSearchParams(query);
  const search = params.get("settlement_q") ?? "";
  const status = params.get("settlement_status") ?? "all";
  const from = params.get("settlement_from") ?? "";
  const to = params.get("settlement_to") ?? "";
  const [trendState, setTrendState] = useState<{
    rows: SettlementTrend[];
    loading: boolean;
    error: string | null;
  }>({ rows: [], loading: true, error: null });
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/settlements/trends", { signal: controller.signal })
      .then(async (response) => {
        const payload = (await response.json()) as Payload;
        if (!response.ok || payload.error)
          throw new Error(
            payload.error?.message ??
              `Trend query failed (${response.status}).`,
          );
        if (!controller.signal.aborted)
          setTrendState({
            rows: Array.isArray(payload.data)
              ? (payload.data as SettlementTrend[])
              : [],
            loading: false,
            error: null,
          });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setTrendState({
            rows: [],
            loading: false,
            error:
              error instanceof Error
                ? error.message
                : "Settlement trends are unavailable.",
          });
      });
    return () => controller.abort();
  }, []);
  const updateFilters = (updates: Record<string, string | null>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(updates)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    const nextQuery = next.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ""}${window.location.hash}`,
    );
    window.dispatchEvent(new Event(RESEARCH_FILTER_EVENT));
  };
  const statuses = [...new Set(records.map((row) => row.status))].sort();
  const filtered = records
    .filter((row) => {
      const text = [
        row.outcome_id,
        row.status,
        row.settlement_label,
        row.validation_summary,
        row.evidence_source,
      ]
        .join(" ")
        .toLocaleLowerCase();
      const day = row.settlement_time.slice(0, 10);
      return (
        (status === "all" || row.status === status) &&
        (!search.trim() || text.includes(search.trim().toLocaleLowerCase())) &&
        (!from || day >= from) &&
        (!to || day <= to)
      );
    })
    .sort(
      (a, b) =>
        Date.parse(b.settlement_time) - Date.parse(a.settlement_time) ||
        a.outcome_id - b.outcome_id,
    );
  const verifiedCount = records.filter(
    (row) => row.status === "verified_source_binary",
  ).length;
  const latest = records
    .map((row) => row.settlement_time)
    .filter(Boolean)
    .sort()
    .at(-1);
  const earliest = records
    .map((row) => row.settlement_time)
    .filter(Boolean)
    .sort()[0];
  const daily = new Map<string, { verified: number; other: number }>();
  for (const row of trendState.rows) {
    const value = daily.get(row.settlement_date) ?? { verified: 0, other: 0 };
    if (row.status === "verified_source_binary") value.verified += row.outcomes;
    else value.other += row.outcomes;
    daily.set(row.settlement_date, value);
  }
  const dates = [...daily.keys()].sort();
  const maxDaily = Math.max(
    1,
    ...[...daily.values()].map((row) => row.verified + row.other),
  );
  const chartWidth = Math.max(760, dates.length * 26 + 70);
  const chartBottom = 194;
  const chartHeight = 148;
  const slot = dates.length ? (chartWidth - 70) / dates.length : 20;
  const csvCell = (value: unknown) =>
    `"${String(value ?? "").replaceAll('"', '""')}"`;
  const downloadCsv = () => {
    const generated = new Date().toISOString();
    const headers = [
      "outcome_id",
      "settlement_time",
      "settlement_label",
      "status",
      "source_row_count",
      "yes_payout",
      "no_payout",
      "yes_transaction_count",
      "no_transaction_count",
      "validation_summary",
      "evidence_source",
      "dataset_revision",
      "methodology_version",
      "generated_at_utc",
    ];
    const body = filtered.map((row) =>
      [
        row.outcome_id,
        row.settlement_time,
        row.settlement_label === 1
          ? "YES"
          : row.settlement_label === 0
            ? "NO"
            : null,
        row.status,
        row.source_row_count,
        row.payout_min,
        row.payout_min_no,
        row.side_transaction_count,
        row.side_transaction_count_no,
        row.validation_summary,
        row.evidence_source,
        datasetRevision,
        methodologyVersion,
        generated,
      ]
        .map(csvCell)
        .join(","),
    );
    const url = URL.createObjectURL(
      new Blob(
        [[headers.map(csvCell).join(","), ...body].join("\r\n") + "\r\n"],
        { type: "text/csv;charset=utf-8" },
      ),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `hip4-settlements-${datasetRevision.slice(0, 8)}.csv`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <>
      <section className="settlement-kpis">
        <article>
          <span>CANONICAL RECORDS</span>
          <b>{records.length.toLocaleString()}</b>
          <small>one record per outcome</small>
        </article>
        <article>
          <span>PAIRED BINARY VERIFIED</span>
          <b>{verifiedCount.toLocaleString()}</b>
          <small>
            {records.length
              ? `${((verifiedCount / records.length) * 100).toFixed(1)}% of records`
              : "No records"}
          </small>
        </article>
        <article>
          <span>NOT BINARY VERIFIED</span>
          <b>{(records.length - verifiedCount).toLocaleString()}</b>
          <small>excluded from binary labels</small>
        </article>
        <article>
          <span>OBSERVED SETTLEMENT RANGE</span>
          <b>
            {earliest ? new Date(earliest).toLocaleDateString() : "—"} –{" "}
            {latest ? new Date(latest).toLocaleDateString() : "—"}
          </b>
          <small>source event timestamps</small>
        </article>
      </section>
      <section className="panel settlement-trends-panel">
        <div className="panel-head">
          <div>
            <div className="section-kicker">SETTLEMENTS BY UTC DAY</div>
            <h2>Observed payout activity</h2>
            <p>
              Daily records are grouped by their audit status. The source does
              not provide independent parent-event counts.
            </p>
          </div>
          <div className="settlement-trend-legend">
            <span>
              <i className="verified-swatch" />
              Paired binary verified
            </span>
            <span>
              <i className="other-swatch" />
              Other status
            </span>
          </div>
        </div>
        {trendState.error && (
          <p className="market-detail-notice" role="status">
            {trendState.error}
          </p>
        )}
        {trendState.loading ? (
          <p className="horizon-status" role="status">
            Loading settlement trend…
          </p>
        ) : dates.length ? (
          <div className="settlement-chart-scroll">
            <svg
              className="settlement-daily-chart"
              viewBox={`0 0 ${chartWidth} 240`}
              role="img"
              aria-label="Daily count of canonical settlements by audit status"
            >
              {[0, 0.5, 1].map((fraction) => (
                <g key={fraction}>
                  <line
                    x1="54"
                    x2={chartWidth - 12}
                    y1={chartBottom - fraction * chartHeight}
                    y2={chartBottom - fraction * chartHeight}
                    className="chart-grid"
                  />
                  <text
                    x="44"
                    y={chartBottom - fraction * chartHeight + 4}
                    textAnchor="end"
                    className="chart-tick"
                  >
                    {Math.round(maxDaily * fraction)}
                  </text>
                </g>
              ))}
              {dates.map((date, index) => {
                const values = daily.get(date)!;
                const total = values.verified + values.other;
                const x = 58 + index * slot;
                const verifiedHeight =
                  (values.verified / maxDaily) * chartHeight;
                const otherHeight = (values.other / maxDaily) * chartHeight;
                return (
                  <g key={date}>
                    <rect
                      x={x}
                      y={chartBottom - verifiedHeight}
                      width={Math.max(4, slot * 0.66)}
                      height={verifiedHeight}
                      className="settlement-verified-bar"
                    >
                      <title>{`${date} · ${values.verified} paired binary verified`}</title>
                    </rect>
                    <rect
                      x={x}
                      y={chartBottom - verifiedHeight - otherHeight}
                      width={Math.max(4, slot * 0.66)}
                      height={otherHeight}
                      className="settlement-other-bar"
                    >
                      <title>{`${date} · ${values.other} other status · ${total} total`}</title>
                    </rect>
                    {(index % Math.max(1, Math.ceil(dates.length / 12)) === 0 ||
                      index === dates.length - 1) && (
                      <text x={x} y="220" className="chart-tick">
                        {date.slice(5)}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
        ) : (
          <div className="research-state">
            <h2>No settlement dates in this sample</h2>
            <p>The trend endpoint returned no dates for this warehouse.</p>
          </div>
        )}
      </section>
      <section className="panel settlement-table-panel">
        <div className="panel-head">
          <div>
            <div className="section-kicker">CANONICAL AUDIT LOG</div>
            <h2>{filtered.length.toLocaleString()} matching outcomes</h2>
            <p>
              Open an outcome to inspect its source payout rows and the
              validation decision.
            </p>
          </div>
          <button type="button" className="export-button" onClick={downloadCsv}>
            ↓ Export filtered CSV
          </button>
        </div>
        <div className="settlement-controls">
          <label>
            Search records
            <input
              type="search"
              value={search}
              onChange={(event) =>
                updateFilters({ settlement_q: event.target.value || null })
              }
              placeholder="Outcome ID, status, or validation rule"
            />
          </label>
          <label>
            Status
            <select
              value={status}
              onChange={(event) =>
                updateFilters({
                  settlement_status:
                    event.target.value === "all" ? null : event.target.value,
                })
              }
            >
              <option value="all">All statuses</option>
              {statuses.map((value) => (
                <option key={value} value={value}>
                  {value.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </label>
          <label>
            From UTC date
            <input
              type="date"
              value={from}
              onChange={(event) =>
                updateFilters({ settlement_from: event.target.value || null })
              }
            />
          </label>
          <label>
            Through UTC date
            <input
              type="date"
              value={to}
              onChange={(event) =>
                updateFilters({ settlement_to: event.target.value || null })
              }
            />
          </label>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Settlement time</th>
                <th>Outcome</th>
                <th>Result</th>
                <th>Audit status</th>
                <th>Source rows</th>
                <th>YES payout</th>
                <th>NO payout</th>
                <th>Transactions · YES/NO</th>
                <th>Validation</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => (
                <tr key={row.outcome_id}>
                  <td>{new Date(row.settlement_time).toLocaleString()}</td>
                  <td>
                    <Link href={`/markets/${row.outcome_id}`}>
                      #{row.outcome_id}
                    </Link>
                  </td>
                  <td>
                    {row.settlement_label === 1
                      ? "YES"
                      : row.settlement_label === 0
                        ? "NO"
                        : "—"}
                  </td>
                  <td>{row.status.replaceAll("_", " ")}</td>
                  <td>{row.source_row_count.toLocaleString()}</td>
                  <td>{row.payout_min?.toFixed(4) ?? "—"}</td>
                  <td>{row.payout_min_no?.toFixed(4) ?? "—"}</td>
                  <td>
                    {row.side_transaction_count} /{" "}
                    {row.side_transaction_count_no}
                  </td>
                  <td title={row.validation_summary}>
                    {row.validation_summary.replaceAll("; ", " · ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!filtered.length && (
          <div className="research-state">
            <h2>No settlements match these filters</h2>
            <p>Adjust the search, status, or UTC date range.</p>
          </div>
        )}
      </section>
    </>
  );
}

export default function ResearchPage({
  page,
  marketId,
}: {
  page: string;
  marketId?: string;
}) {
  const definition = pages[page] ?? pages.markets;
  const [loaded, setLoaded] = useState<{
    key: string;
    payload: Payload;
  } | null>(null);
  const key = marketId ? `/api/v1/markets/${marketId}` : definition.endpoint;
  const payload = loaded?.key === key ? loaded.payload : null;
  useEffect(() => {
    const api = "";
    const path = marketId
      ? `/api/v1/markets/${encodeURIComponent(marketId)}`
      : definition.endpoint;
    const controller = new AbortController();
    fetch(`${api}${path}`, { signal: controller.signal })
      .then(async (r) => setLoaded({ key: path, payload: await r.json() }))
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError"))
          setLoaded({
            key: path,
            payload: {
              error: {
                message:
                  "API unavailable. Start the local API and load the warehouse to view results.",
              },
            },
          });
      });
    return () => controller.abort();
  }, [definition.endpoint, marketId]);
  const rows = flatten(payload?.data);
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))].slice(
    0,
    12,
  );
  const api = "";
  return (
    <main className="research-shell">
      <aside className="sidebar">
        <Link className="brand" href="/">
          <span className="brand-glyph">
            H<span>4</span>
          </span>
          <span className="brand-name">
            SETTLEMENT
            <br />
            RESEARCH
          </span>
        </Link>
        <div className="side-label">RESEARCH</div>
        <nav className="nav-list" aria-label="Research sections">
          {[
            ["Overview", "/"],
            ["Calibration", "/calibration"],
            ["Horizons", "/horizons"],
            ["Markets", "/markets"],
            ["Settlements", "/settlements"],
            ["Data quality", "/data-quality"],
            ["Coverage", "/coverage"],
            ["Bias", "/bias"],
            ["Segments", "/segments"],
            ["Recalibration", "/recalibration"],
            ["Methodology", "/methodology"],
          ].map(([label, href]) => (
            <Link className="nav-item" href={href} key={href}>
              <span className="mark">◈</span>
              <span>{label}</span>
            </Link>
          ))}
        </nav>
        <div className="sidebar-bottom">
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
      <section className="main-area">
        <header className="topbar">
          <div className="crumb">
            <Link href="/">RESEARCH</Link>
            <b>/</b> {marketId ? `Outcome ${marketId}` : definition.title}
          </div>
          <span className="snapshot">
            {payload?.meta?.ready
              ? "WAREHOUSE READY"
              : "LOCAL RESEARCH SNAPSHOT"}
          </span>
        </header>
        <div className="content">
          <section className="hero">
            <div>
              <div className="eyebrow">
                <span className="eyebrow-line" />
                {marketId ? "OUTCOME DETAIL" : definition.eyebrow}
              </div>
              <h1>{marketId ? `Outcome ${marketId}` : definition.title}</h1>
              <p className="hero-copy">
                {marketId
                  ? "Outcome identity and settlement evidence available in the acquired source snapshot."
                  : definition.description}
              </p>
            </div>
            <div className="hero-aside">
              <span className="aside-index">DATA REVISION</span>
              <div className="aside-question">
                {payload?.meta?.dataset_revision?.slice(0, 12) ??
                  "Awaiting API"}
              </div>
              <span className="aside-note">
                Methodology v{payload?.meta?.methodology_version ?? "0.2.0"} ·
                outcome-weighted
              </span>
            </div>
          </section>
          {payload?.error ? (
            <section className="panel research-state" role="status">
              <h2>Results unavailable</h2>
              <p>{payload.error.message}</p>
            </section>
          ) : !payload ? (
            <section className="panel research-state" role="status">
              <h2>Loading verified results</h2>
              <p>Querying the local read-only analytical warehouse…</p>
            </section>
          ) : payload.warning ? (
            <section className="panel research-state">
              <h2>Coverage note</h2>
              <p>{payload.warning}</p>
            </section>
          ) : null}
          {marketId && rows.length > 0 ? (
            <MarketDetailExplorer marketId={marketId} detail={rows[0]} />
          ) : page === "horizons" && rows.length > 0 ? (
            <HorizonExplorer summaries={rows as unknown as HorizonScore[]} />
          ) : page === "calibration" && rows.length > 0 ? (
            <CalibrationExplorer
              summaries={rows as unknown as CalibrationSummary[]}
              datasetRevision={payload?.meta?.dataset_revision ?? "unknown"}
              methodologyVersion={payload?.meta?.methodology_version ?? "0.2.0"}
            />
          ) : page === "recalibration" && rows.length > 0 ? (
            <RecalibrationExplorer
              runs={rows as unknown as RecalibrationRun[]}
            />
          ) : page === "markets" && rows.length > 0 ? (
            <MarketExplorer
              records={rows as unknown as MarketRecord[]}
              datasetRevision={payload?.meta?.dataset_revision ?? "unknown"}
              methodologyVersion={payload?.meta?.methodology_version ?? "0.2.0"}
            />
          ) : page === "settlements" && rows.length > 0 ? (
            <SettlementHistoryExplorer
              records={rows as unknown as SettlementRecord[]}
              datasetRevision={payload?.meta?.dataset_revision ?? "unknown"}
              methodologyVersion={payload?.meta?.methodology_version ?? "0.2.0"}
            />
          ) : rows.length > 0 ? (
            <section className="panel research-table-panel">
              <div className="panel-head">
                <div>
                  <div className="section-kicker">OBSERVED DATA</div>
                  <h2>{rows.length.toLocaleString()} records in response</h2>
                  <p>
                    Values are read from the local DuckDB warehouse or the Rust
                    analytical API.
                  </p>
                </div>
                <div className="chart-export-actions">
                  <a
                    className="export-button"
                    href={`${api}/api/v1/export?limit=10000&format=json`}
                  >
                    ↓ JSON
                  </a>
                  <a
                    className="export-button"
                    href={`${api}/api/v1/export?limit=10000&format=csv`}
                  >
                    ↓ CSV
                  </a>
                  <a
                    className="export-button"
                    href={`${api}/api/v1/export?limit=10000&format=parquet`}
                  >
                    ↓ Parquet
                  </a>
                </div>
              </div>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      {columns.map((column) => (
                        <th key={column}>{column.replaceAll("_", " ")}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, i) => (
                      <tr key={i}>
                        {columns.map((column) => (
                          <td key={column}>
                            {typeof row[column] === "object"
                              ? JSON.stringify(row[column])
                              : row[column] == null
                                ? "—"
                                : String(row[column])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : payload?.data != null && !payload.warning ? (
            <section className="panel research-state">
              <h2>No rows in this sample</h2>
              <p>
                The API returned no eligible observations for this view. This is
                a coverage result, not a zero score.
              </p>
            </section>
          ) : null}
          <section className="bottom-note">
            <span className="note-symbol">↗</span>
            <div>
              <b>Interpret with care.</b> The dated source snapshot has
              source-verified payout pairs, but parent event links and market
              categories are unavailable. Forecasts are retrospective and
              outcome-weighted.
            </div>
            <Link href="/methodology">Methodology →</Link>
          </section>
        </div>
      </section>
    </main>
  );
}
