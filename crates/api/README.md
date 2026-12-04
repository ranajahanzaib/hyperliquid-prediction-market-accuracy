# HIP-4 Research API

This Axum service exposes read-only analytical queries over a local DuckDB warehouse built by the repository's Python pipeline. It does not connect to exchange accounts, sign transactions, or provide trading functionality.

## Run locally

From the repository root, build the warehouse using the steps in the [development guide](../../docs/development.md), then start the API:

```sh
HIP4_WAREHOUSE="$PWD/data/warehouse/hip4.duckdb" \
HIP4_DATASET_REVISION=6b40203b4363771c26d4b1ecfda7dca92263e3d4 \
cargo run --manifest-path crates/api/Cargo.toml
```

The service binds to `127.0.0.1:8080` by default. `/api-docs/openapi.json` describes the available routes. See the [API reference](../../docs/api.md) for query semantics and provenance fields.

The API has no authentication or authorization. Keep it on localhost or a trusted private network. See the [security policy](../../.github/SECURITY.md) and [deployment guide](../../docs/deployment.md).
