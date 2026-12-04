# HIP-4 Settlement Research

An auditable research application for studying how Hyperliquid HIP-4 outcome-token execution prices relate to verified binary settlement payouts. It acquires source Parquet, normalizes genuine executions separately from lifecycle events, audits payout evidence, extracts point-in-time forecast observations, calculates calibration statistics in Python, exposes a read-only Rust API, and provides a Next.js research UI.

![HIP-4 Settlement Research Overview](docs/screenshots/overview.png)

## Quick start

Requirements: Python 3.12+, uv, Rust stable, Node.js 22, and Corepack (to run the pnpm version pinned by the workspace).

```sh
make setup
make data-sample                 # May 2026 bounded sample
# Or run `make data-full` to acquire every dated HIP-4 source file at the current revision.
make normalize
make settlements
make forecasts                   # 24-hour maximum staleness
make analytics                   # deterministic seed 42
make recalibrate                 # daily expanding-window, out-of-sample comparison
make validate
```

Run services in separate terminals:

```sh
HIP4_WAREHOUSE="$PWD/data/warehouse/hip4.duckdb" \
HIP4_DATASET_REVISION=6b40203b4363771c26d4b1ecfda7dca92263e3d4 \
cargo run --manifest-path crates/api/Cargo.toml
```

```sh
cd apps/web
API_PROXY_URL=http://127.0.0.1:8080 pnpm dev
```

Then open `http://localhost:3000`. Docker Compose is available after the warehouse is built: `docker compose up --build`. Compose publishes both services on loopback only.

Run the automated checks with `make test` and build both services with `make build`.

## Interface & research views

The Next.js frontend queries the read-only Rust/DuckDB API across dedicated analytical views:

| Calibration Explorer | Forecast Horizons |
| --- | --- |
| ![Calibration Explorer](docs/screenshots/calibration.png) | ![Forecast Horizons](docs/screenshots/horizons.png) |
| Reliability curves with 95% Wilson intervals, estimator comparisons, and SVG/PNG export. | Brier score and coverage across 14 settlement-relative cutoffs (`At settlement` to `90d`). |

| Recalibration Lab | Settlement Audit |
| --- | --- |
| ![Recalibration Lab](docs/screenshots/recalibration.png) | ![Settlement Audit](docs/screenshots/settlements.png) |
| Walk-forward out-of-sample comparison of expanding base rate, logistic, and isotonic recalibration. | Paired binary payout verification audit log and daily settlement activity. |

| Outcome Detail |
| --- |
| ![Outcome Detail](docs/screenshots/outcome-detail.png) |
| Per-outcome identity, canonical settlement evidence, and non-interpolated execution/candle price history. |

## Verified source snapshot

The source inventory is pinned to Hydromancer Reservoir revision `6b40203b4363771c26d4b1ecfda7dca92263e3d4`. It contains seven monthly HIP-4 fill files (May through November 2026) and 365 daily candle files (November 18, 2025 through November 17, 2026). The full run downloaded and checksummed those files, then filtered candles to `asset_class = 'outcome'`. Raw and derived Parquet files and the DuckDB warehouse are local artifacts ignored by Git.

Across the full dated source, normalization produced 12,049,900 canonical crossed Buy/Sell executions, 15,832,672 lifecycle rows, and 4,660,796 HIP-4 outcome candles. The source payout rules verified 25,472 complementary binary settlements; 553 outcomes remained insufficient-evidence and 13 had fractional payouts. All 12,049,900 canonical execution IDs were unique, all official token-asset encodings matched, and the leakage/data-quality validator reported zero violations.

The pipeline generated 1,783,040 forecast rows across 14 horizons and five estimators. For the default last complement-normalized execution estimator, the 60-minute cohort contains 5,248 eligible outcomes (Brier score 0.0656; ECE 0.0238). Coverage falls to 138 at seven days, 95 at fourteen days, 39 at thirty days, and zero at ninety days. These are descriptive, outcome-weighted estimates; parent event/question IDs are unavailable, so event-clustered uncertainty and category comparisons are not claimed. Settlement verification uses paired source payout evidence and has not been independently cross-checked against metadata.

`make data-sample` remains the bounded May 2026 quick start. `make data-full` discovers the available dated source files at the pinned revision. The active request is recorded in `data/manifests/ingestion.json`, while `sample.json` and `full.json` retain separate run provenance.

## Research safeguards

- Canonical executions require `crossed = true` and direction `Buy` or `Sell`.
- Settlement, split, merge, negate, and other lifecycle records never enter trade forecasts.
- Settlement labels require paired, aligned, complementary binary payouts.
- Settlement-relative forecasts are retrospective; future trades and incomplete/future candles are excluded.
- Staleness is capped; missing horizons remain missing.
- Outcome-level uncertainty is not described as independent-event uncertainty.
- Undefined metrics are null; empty calibration bins are omitted.
- Recalibration labels enter training only after settlement and a UTC day-start embargo; scores are reported on later out-of-sample forecasts.

## Repository

- `src/hip4_research/`: source acquisition, normalization, settlements, forecasts, and statistics
- `crates/api/`: read-only Axum API backed by DuckDB
- `apps/web/`: Next.js dashboard and research routes
- `data/manifests/`: source revision, checksums, schemas, and analysis metadata
- `docs/`: source audit, methodology, architecture, API, deployment, and limitations

See [development](docs/development.md), [architecture](docs/architecture.md), [data source audit](docs/data-source-audit.md), [settlement reconstruction](docs/settlement-reconstruction.md), [statistical metrics](docs/statistical-metrics.md), and [limitations](docs/limitations.md).

This is a local research application, not a hosted market-data service. The API has no authentication or authorization and should not be exposed to an untrusted network. Results are retrospective and are not trading advice.

Source: [Hydromancer Reservoir](https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir), CC BY 4.0. Attribution: “Hydromancer. Reservoir: Hyperliquid historical market data.” The outcome token encoding follows [Hyperliquid's asset ID documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids).

See [Contributing](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md), and the [Security Policy](.github/SECURITY.md) before participating.

## License & Custom Work

[![Hire me](https://img.shields.io/badge/Open%20to%20work-work%40withrana.com-brightgreen)](mailto:work@withrana.com) [![LinkedIn](https://img.shields.io/badge/LinkedIn-workwithrana-0A66C2?style=flat&logo=linkedin&logoColor=white)](https://www.linkedin.com/in/workwithrana)
[![Upwork](https://img.shields.io/badge/Upwork-Hire%20Me-14A800?style=flat&logo=upwork&logoColor=white)](https://www.upwork.com/freelancers/~01bbcf6edb91a8df5f)
[![Contra](https://img.shields.io/badge/Contra-Hire%20Me-000000?style=flat)](https://contra.com/ranajahanzaib/)

**License:** MIT, see [LICENSE](LICENSE). Free for personal, academic, and commercial use.

**Author:** Rana Jahanzaib

**Need this built for your stack?** Email me what you're working on: work@withrana.com
