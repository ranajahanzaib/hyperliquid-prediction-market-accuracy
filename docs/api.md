# API reference

The Rust service exposes read-only routes under `/api/v1`. `/health`, `/ready`, and `/api-docs/openapi.json` support service checks and discovery. Analytical JSON responses include the API and methodology versions, dataset revision, UTC generation time, warehouse readiness, and any coverage warning. Pagination is bounded, and unsupported filters return HTTP 400.

Core routes include `/overview`, `/calibration`, `/calibration/buckets`, `/calibration/observations`, `/metrics`, `/horizons`, `/markets`, `/markets/{id}`, `/markets/{id}/prices`, `/markets/{id}/forecasts`, `/markets/{id}/settlement`, `/markets/{id}/settlement/evidence`, `/settlements`, `/settlements/trends`, `/bias`, `/segments`, `/recalibration/runs`, `/data-quality`, `/coverage`, `/filters`, `/metadata`, and `/export`.

`GET /api/v1/markets` returns outcome identity, canonical settlement status, and the 60-minute last complement-normalized forecast when present. Trade counts use eligible forecast cutoffs and count only source executions at or before the cutoff. Individual Brier loss and directional correctness are null without an eligible probability and verified binary label; an exact 0.5 forecast has undefined directional correctness.

`GET /api/v1/markets/{id}/prices` returns a bounded, newest-first mix of source execution prints and one-minute candle closes. Both YES and NO token prices are mapped to affirmative probability using the observed outcome side. Rows retain their source kind, token, source record, and unnormalized side price. The market detail view draws observations as points and does not interpolate through missing timestamps.

`GET /api/v1/markets/{id}/settlement/evidence` groups holder-level settlement rows by side, token, timestamp, payout, and transaction. It returns a bounded sample of source trade identifiers and provenance fields, and omits wallet addresses. The canonical `/settlement` record remains the authoritative validation decision.

`GET /api/v1/settlements` returns the canonical per-outcome audit log with a bounded page. `GET /api/v1/settlements/trends` returns counts grouped by UTC settlement date and canonical audit status; it does not infer scheduled expiry, independent event counts, or a settlement delay.

`GET /api/v1/horizons` returns available-cohort metrics by default, including Brier skill against the constant 50% reference, median and 90th-percentile source-observation age in microseconds for eligible labeled forecasts, directional accuracy, non-tied directional coverage, and the non-tied outcome count. Exactly 0.5 forecasts are excluded from directional accuracy and coverage is reported against eligible labeled outcomes. For a same-outcome comparison, pass `cohort=matched`, at least two distinct supported values in comma-separated `horizons` (for example `60,240,1440`), and an optional supported `estimator`. The API intersects outcome IDs that have an eligible labeled observation at every selected horizon, then recomputes the metrics, reliability bins, source-age quantiles, and directional statistics on that common set. Sparse and empty matched cohorts remain explicit in the response.

`GET /api/v1/calibration/observations` supports bounded `limit` and `offset` pagination, optional supported `horizon_minutes` and `estimator` filters, and `cohort=all|eligible` (default `all`). The eligible cohort includes only rows with `eligibility_status=eligible` and a verified binary settlement label. The UI requests this cohort and withholds the interactive estimate if it exceeds 10,000 rows, rather than presenting a partial cohort as complete.

## Observation exports

`GET /api/v1/export` returns forecast observations as JSON by default. Set `format=json`, `format=csv`, or `format=parquet` to select an encoding. The optional `limit` is clamped to 1–10,000 (default 1,000); `offset` is clamped to 1,000,000. Optional `horizon_minutes` and `estimator` filters accept only values present in the supported methodology. `cohort=all` (the default) returns all forecast observations; `cohort=eligible` returns only rows marked eligible with a non-null settlement label. Unsupported format or filter values return HTTP 400.

Successful exports carry `Content-Disposition`, `X-Data-Source`, `X-Dataset-Revision`, `X-Methodology-Version`, `X-Generated-At-UTC`, `X-Export-Format`, `X-Export-Limit`, and `X-Export-Offset` headers. Applied horizon and estimator filters appear in `X-Forecast-Horizon-Minutes` and `X-Forecast-Estimator`; `X-Export-Date-Range` records `all-available`, and `X-Export-Cohort` records the selected cohort. The CSV and Parquet files contain the same 12 observation fields, including settlement label, source record, staleness, and eligibility status. These are retrospective forecast observations, not trading signals.

The calibration page can also download SVG and PNG reliability charts and a JSON research configuration. Its observation downloads use the eligible labeled cohort shown by the chart. The configuration records the dataset revision, methodology, source, the full available date range, active horizon and estimator, cohort, weighting, and generation time. The current UI uses the full available observation date range.

DuckDB's JSON and Parquet extensions are bundled, so query and export paths do not download extensions at runtime. Query work runs through bounded blocking workers; work exceeding 20 seconds is interrupted. CORS exposes export provenance headers to browser clients.

The current API is a local research prototype, not an internet-facing deployment: CORS is open, and authentication, request tracing, and compression are not configured. Keep it on localhost or a trusted private network.
