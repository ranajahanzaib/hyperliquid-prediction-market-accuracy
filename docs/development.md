# Development

## Python

```sh
uv sync
uv run hip4-research discover
uv run hip4-research sample --start 2026-05-01 --end 2026-06-01
uv run hip4-research full  # all date-partitioned files currently in the source inventory
uv run hip4-research normalize
uv run hip4-research forecasts --max-staleness-minutes 1440
uv run hip4-research analytics --seed 42 --bootstrap-samples 2000
uv run hip4-research recalibrate --horizon-minutes 60
uv run hip4-research validate
uv run pytest
```

The default data root is `data/`. Raw files and generated Parquet are ignored by Git; the small revision/checksum manifests are retained. Sample acquisition fetches only HIP-4 fill files and 1m candle files overlapping the selected UTC interval. Full acquisition derives its half-open date range from the current remote file inventory and fetches only those same two components. Downloads run with four workers, validate Parquet metadata and SHA-256 checksums, and resume by skipping files whose local checksum matches the manifest.

Recalibration runs use a daily expanding-window walk-forward design. At each UTC test-day start, only labels with settlement times strictly before that boundary enter training. The default run compares original probabilities, an expanding historical base rate, logistic recalibration, and isotonic regression (when the training cohort reaches its minimum size). Each model is compared with the original on the exact same test outcomes. The command writes the latest run to a Parquet artifact and retains distinct content-sensitive runs in the warehouse; rerunning the same configuration and sample replaces that run instead of duplicating it. Results include test metrics, training counts and date ranges, model configuration, data revision, and methodology version. Parent-event clustering is unavailable in the source data.

## Frontend

```sh
cd apps/web
API_PROXY_URL=http://127.0.0.1:8080 corepack pnpm dev
```

## Rust API

```sh
cd crates/api
HIP4_WAREHOUSE="$PWD/../../data/warehouse/hip4.duckdb" \
HIP4_DATASET_REVISION=6b40203b4363771c26d4b1ecfda7dca92263e3d4 \
cargo run
```

The API binds `127.0.0.1:8080` by default. `/health` reports process health; `/ready` reports whether the configured warehouse exists. Set `HIP4_API_ADDR` to change the bind address and `HIP4_DATASET_REVISION` to expose the current input revision. Analytical endpoints remain unavailable until the local warehouse is built.
