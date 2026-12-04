from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import polars as pl


def main() -> None:
    parser = argparse.ArgumentParser(description="Measure local source Parquet scan performance; no projected future claims.")
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    args = parser.parse_args()
    root = args.data_dir
    results = []
    for table in ("hip4_fills", "candles_1m"):
        files = sorted((root / "raw" / table).glob("*.parquet"))
        if not files:
            results.append({"table": table, "status": "not_downloaded"})
            continue
        started = time.perf_counter()
        scan = pl.scan_parquet([str(path) for path in files])
        rows = scan.select(pl.len()).collect().item()
        elapsed = time.perf_counter() - started
        results.append({
            "table": table, "status": "measured", "rows": rows,
            "files": len(files), "bytes": sum(path.stat().st_size for path in files),
            "projected_scan_seconds": round(elapsed, 6),
            "projected_scan_rows_per_second": round(rows / elapsed, 2) if elapsed else None,
            "measurement": "single local Polars lazy row-count scan; cache state and hardware affect result",
        })
    print(json.dumps({"kind": "local_source_scan_benchmark", "results": results}, indent=2))


if __name__ == "__main__":
    main()
