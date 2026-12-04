# Architecture

Python owns acquisition, schema checks, canonicalization, settlement audits, point-in-time forecasts and statistical calculations. Polars processes Parquet lazily; DuckDB stores local read-optimized tables. The Rust Axum service serves parameterized, bounded read-only analytical queries. Next.js renders the research interface and consumes the API.

```text
Hydromancer Reservoir (pinned revision)
  -> Python/Polars -> provenance manifests + Parquet
  -> DuckDB analytical warehouse
  -> Rust/Axum JSON API
  -> Next.js research views
```

Raw and derived datasets are ignored by Git. The reproducible May 2026 snapshot, source revision and checksums are represented in `data/manifests`. The local warehouse is built by `hip4-research normalize`, forecasts by `hip4-research forecasts`, and evaluation summaries by `hip4-research analytics`.

No separate metadata microservice is required. Missing question/category metadata remains null and disables unsupported comparisons. The API uses `spawn_blocking`, a four-query semaphore and a 20-second request timeout for synchronous DuckDB work.
