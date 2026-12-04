# Performance and current benchmark

The processing path uses Polars lazy scans and streaming Parquet sinks for normalization. The Rust API bounds query concurrency to four and pages large tables. The dashboard requests aggregated calibration data rather than rendering raw trades.

Run `make benchmark` to measure local source-Parquet lazy row-count scans. No throughput or latency target is claimed yet. The complete dated source snapshot has been acquired and processed locally, but the row-count benchmark below is still a single-month warm-cache scan; it does not establish full-history ingestion throughput, peak memory, or multi-user query performance. Category heatmaps, temporal block bootstrap, query caching, chart downsampling and large-data benchmarks remain future work.

## Observed local scan (2026-12-04)

On the acquired sample, a single Polars lazy row-count scan read 2,621,478 fill rows from one 95,369,673-byte Parquet file in 0.136 seconds (19.3M rows/s reported by the benchmark) and 9,283,305 all-class candle rows from 31 files totaling 164,991,585 bytes in 0.024 seconds (388.8M rows/s). These are warm-cache row-count scans, not decompression-heavy normalization or a sustained throughput benchmark; they should not be extrapolated to ingestion or full-history performance.
