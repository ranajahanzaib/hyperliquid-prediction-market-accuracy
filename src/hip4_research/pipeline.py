from __future__ import annotations

import json
from datetime import UTC, date, datetime
from pathlib import Path

import duckdb
import polars as pl
import typer

from hip4_research import METHODOLOGY_VERSION
from hip4_research.evaluation import evaluate_forecast_table
from hip4_research.forecasts import DEFAULT_HORIZONS_MINUTES, extract_forecast_cohort
from hip4_research.ingest import (
    download,
    file_coverage,
    inspect,
    list_files,
    selected_files,
)
from hip4_research.recalibration import expanding_recalibration_runs
from hip4_research.settlements import reconstruct_settlements

app = typer.Typer(no_args_is_help=True, help="Acquire and process auditable HIP-4 datasets.")
ROOT = Path("data")


def _ingestion_request(data_dir: Path) -> dict | None:
    """Load the active dataset request, with compatibility for earlier manifests."""
    manifest_dir = data_dir / "manifests"
    for name in ("ingestion.json", "sample.json", "full.json"):
        path = manifest_dir / name
        if path.exists():
            return json.loads(path.read_text())
    return None


@app.command()
def discover() -> None:
    """List the remote HIP-4 file inventory and revisions without downloading data."""
    for table in ("hip4_fills", "candles_1m"):
        files, revision = list_files(table)
        print(json.dumps({"table": table, "revision": revision, "file_count": len(files), "bytes": sum(row.get("size", 0) for row in files), "first": files[0]["path"] if files else None, "last": files[-1]["path"] if files else None}, indent=2))


@app.command()
def sample(start: str = "2026-05-01", end: str = "2026-06-01", data_dir: Path = ROOT) -> None:
    """Download HIP-4-only files overlapping [START, END), with checksums and revision manifest."""
    start_day, end_day = date.fromisoformat(start), date.fromisoformat(end)
    if end_day <= start_day:
        raise typer.BadParameter("end must be later than start")
    _sample_range(start_day, end_day, data_dir, mode="sample")


def _sample_range(
    start_day: date,
    end_day: date,
    data_dir: Path,
    inventories: dict | None = None,
    *,
    mode: str,
) -> None:
    start, end = start_day.isoformat(), end_day.isoformat()
    table_revisions = {}
    table_paths = {}
    for table in ("hip4_fills", "candles_1m"):
        files, revision = inventories[table] if inventories is not None else list_files(table)
        chosen = selected_files(table, files, start_day, end_day)
        if not chosen:
            raise RuntimeError(f"No files found for {table} between {start} and {end}")
        paths = download(table, chosen, revision, data_dir)
        table_revisions[table] = revision
        table_paths[table] = [str(path) for path in paths]
        report = inspect(paths)
        print(json.dumps({"table": table, "revision": revision, **report}, indent=2))
    (data_dir / "manifests").mkdir(parents=True, exist_ok=True)
    manifest = {
        "mode": mode,
        "start_utc": start,
        "end_utc_exclusive": end,
        "dataset_revisions": table_revisions,
        "source_files": table_paths,
        "methodology_version": METHODOLOGY_VERSION,
    }
    encoded = json.dumps(manifest, indent=2) + "\n"
    (data_dir / "manifests" / f"{mode}.json").write_text(encoded)
    (data_dir / "manifests" / "ingestion.json").write_text(encoded)


@app.command()
def full(data_dir: Path = ROOT) -> None:
    """Download all currently published dated HIP-4 fills and outcome candles."""
    inventories = {table: list_files(table) for table in ("hip4_fills", "candles_1m")}
    intervals = [
        interval
        for files, _revision in inventories.values()
        for item in files
        if (interval := file_coverage(item)) is not None
    ]
    if not intervals:
        raise RuntimeError("The source inventory contains no files with recognized date coverage")
    start = min(interval[0] for interval in intervals)
    end = max(interval[1] for interval in intervals)
    _sample_range(start, end, data_dir, inventories, mode="full")


@app.command()
def normalize(data_dir: Path = ROOT) -> None:
    """Separate canonical executions from lifecycle records and record settlement evidence."""
    fills = sorted((data_dir / "raw" / "hip4_fills").glob("*.parquet"))
    if not fills:
        raise typer.BadParameter("No raw HIP-4 fills found; run `hip4 sample` first")
    request = _ingestion_request(data_dir)
    revision = request["dataset_revisions"]["hip4_fills"] if request else "unknown"
    raw_scans = [pl.scan_parquet(str(path)) for path in fills]
    raw_lazy = pl.concat(raw_scans, how="diagonal_relaxed")
    schema = set(raw_lazy.collect_schema().names())
    required = {
        "crossed", "direction", "timestamp", "outcome_id", "outcome_side", "price",
        "trade_id", "coin", "size", "tx_hash",
    }
    missing = sorted(required - schema)
    if missing:
        raise RuntimeError(f"Unsupported source schema: missing required columns {missing}")
    physical_types = {name: str(dtype) for name, dtype in raw_lazy.collect_schema().items()}
    required_types = {"timestamp": "Datetime(time_unit='us', time_zone='UTC')", "outcome_id": "UInt32", "outcome_side": "String", "direction": "String", "crossed": "Boolean"}
    per_file_types = [{name: str(dtype) for name, dtype in scan.collect_schema().items()} for scan in raw_scans]
    type_changes = {
        str(path): {name: {"expected": expected, "observed": observed.get(name)} for name, expected in required_types.items() if observed.get(name) != expected}
        for path, observed in zip(fills, per_file_types)
        if any(observed.get(name) != expected for name, expected in required_types.items())
    }
    if type_changes:
        raise RuntimeError(f"Unsupported source type changes: {json.dumps(type_changes, sort_keys=True)}")
    lazy = pl.concat([
        scan.with_columns(pl.lit(str(path)).alias("source_file"), pl.lit(revision).alias("source_revision"))
        for path, scan in zip(fills, raw_scans)
    ], how="diagonal_relaxed")
    prior_schema_path = data_dir / "manifests" / "source-schema.json"
    prior_columns = set(json.loads(prior_schema_path.read_text()).get("schema", {})) if prior_schema_path.exists() else set()
    new_columns = sorted(schema - prior_columns) if prior_columns else []
    removed_columns = sorted(prior_columns - schema) if prior_columns else []
    if request:
        start_time = datetime.fromisoformat(request["start_utc"]).replace(tzinfo=UTC)
        end_time = datetime.fromisoformat(request["end_utc_exclusive"]).replace(tzinfo=UTC)
        lazy = lazy.filter((pl.col("timestamp") >= start_time) & (pl.col("timestamp") < end_time))
    output = data_dir / "processed"
    output.mkdir(parents=True, exist_ok=True)
    is_execution = pl.col("crossed") & pl.col("direction").is_in(["Buy", "Sell"])
    raw_executions = lazy.filter(is_execution)
    bad_prices = raw_executions.filter((pl.col("price") < 0) | (pl.col("price") > 1) | pl.col("price").is_null())
    bad_path = output / "excluded_invalid_executions.parquet"
    bad_prices.sink_parquet(bad_path, compression="zstd")
    executions = raw_executions.filter(pl.col("price").is_between(0, 1, closed="both")).with_columns(
        pl.concat_str([pl.col("source_file"), pl.lit(":"), pl.col("trade_id").cast(pl.String)]).alias("internal_trade_id"),
        pl.col("trade_id").cast(pl.String).alias("source_record_id"),
        pl.col("outcome_id").alias("market_id"),
        pl.col("coin").alias("token_id"),
        pl.col("timestamp").alias("event_timestamp"),
        pl.col("price").cast(pl.Float64).alias("execution_price"),
        pl.col("size").cast(pl.Float64).alias("quantity"),
    )
    lifecycle = lazy.filter(~is_execution)
    exec_path = output / "executions.parquet"
    lifecycle_path = output / "lifecycle_events.parquet"
    executions.sink_parquet(exec_path, compression="zstd")
    lifecycle.sink_parquet(lifecycle_path, compression="zstd")
    # Settlement rows are evidence only: do not infer a binary label from price alone.
    raw_settlement_path = output / "settlement_evidence.parquet"
    lazy.filter(pl.col("direction") == "Settlement").sink_parquet(raw_settlement_path, compression="zstd")
    settlement_rows = pl.read_parquet(raw_settlement_path)
    canonical_settlements = reconstruct_settlements(settlement_rows)
    canonical_settlement_path = output / "settlements.parquet"
    canonical_settlements.write_parquet(canonical_settlement_path, compression="zstd")
    source_revision_candles = request["dataset_revisions"].get("candles_1m", "unknown") if request else "unknown"
    candle_files = sorted((data_dir / "raw" / "candles_1m").glob("*.parquet"))
    if candle_files:
        candle_lazy = pl.scan_parquet([str(path) for path in candle_files])
        candle_columns = set(candle_lazy.collect_schema().names())
        required_candles = {"minute", "asset_class", "coin", "open", "high", "low", "close", "volume"}
        if missing_candles := sorted(required_candles - candle_columns):
            raise RuntimeError(f"Unsupported candle schema: missing required columns {missing_candles}")
        candle_lazy = candle_lazy.filter(pl.col("asset_class") == "outcome")
        if request:
            candle_lazy = candle_lazy.filter((pl.col("minute") >= start_time) & (pl.col("minute") < end_time))
        candle_lazy = candle_lazy.with_columns(pl.lit(source_revision_candles).alias("source_revision"))
        candle_lazy.sink_parquet(output / "outcome_candles.parquet", compression="zstd")
    schema_report = physical_types
    direction_values = lazy.select(pl.col("direction").unique().sort()).collect()["direction"].to_list()
    (data_dir / "manifests" / "source-schema.json").write_text(json.dumps({"schema": schema_report, "methodology_version": METHODOLOGY_VERSION, "schema_evolution": {"new_columns": new_columns, "removed_columns": removed_columns}, "observed_direction_values": direction_values}, indent=2) + "\n")
    side_index = pl.when(pl.col("outcome_side") == "YES").then(0).when(pl.col("outcome_side") == "NO").then(1).otherwise(None)
    token_registry = lazy.group_by("outcome_id", "outcome_side", "coin").agg(
        pl.col("timestamp").min().alias("first_observed_timestamp"),
        pl.col("timestamp").max().alias("last_observed_timestamp"),
        pl.len().alias("source_rows"),
    ).with_columns(
        (10 * pl.col("outcome_id") + side_index).cast(pl.UInt64).alias("official_encoding"),
    ).with_columns(
        pl.concat_str([pl.lit("#"), pl.col("official_encoding").cast(pl.String)]).alias("expected_coin"),
        (pl.col("coin") == pl.concat_str([pl.lit("#"), pl.col("official_encoding").cast(pl.String)])).alias("encoding_verified"),
        pl.lit("Hyperliquid official outcome asset ID encoding").alias("encoding_rule_source"),
    )
    token_registry_path = output / "outcome_tokens.parquet"
    token_registry.sink_parquet(token_registry_path, compression="zstd")
    registry = token_registry.group_by("outcome_id").agg(
        pl.col("outcome_side").unique().sort().alias("observed_sides"),
        pl.col("coin").unique().sort().alias("observed_tokens"),
        pl.col("encoding_verified").all().alias("all_token_encodings_verified"),
        pl.col("first_observed_timestamp").min().alias("first_observed_timestamp"),
        pl.col("last_observed_timestamp").max().alias("last_observed_timestamp"),
    ).with_columns(
        pl.lit(None, dtype=pl.String).alias("market_name"),
        pl.lit(None, dtype=pl.String).alias("question_id"),
        pl.when(pl.col("all_token_encodings_verified")).then(pl.lit("verified_binary_token_encoding")).otherwise(pl.lit("outcome_id_only_encoding_conflict")).alias("identity_status"),
        pl.lit("Hydromancer Reservoir HIP-4 fills").alias("metadata_source"),
    ).rename({"outcome_id": "market_id"})
    registry_path = output / "outcome_registry.parquet"
    registry.sink_parquet(registry_path, compression="zstd")
    warehouse_dir = data_dir / "warehouse"
    warehouse_dir.mkdir(parents=True, exist_ok=True)
    warehouse_path = warehouse_dir / "hip4.duckdb"
    connection = duckdb.connect(str(warehouse_path))
    for table, path in (("executions", exec_path), ("lifecycle_events", lifecycle_path), ("settlement_evidence", raw_settlement_path), ("settlements", canonical_settlement_path), ("outcome_candles", output / "outcome_candles.parquet"), ("outcome_registry", registry_path), ("outcome_tokens", token_registry_path)):
        if path.exists():
            connection.execute(f"CREATE OR REPLACE TABLE {table} AS SELECT * FROM read_parquet(?)", [str(path)])
    connection.close()
    (data_dir / "manifests" / "methodology.json").write_text(json.dumps({"methodology_version": METHODOLOGY_VERSION, "dataset_revision": revision, "timestamp_semantics": "timestamp physical type observed as UTC microseconds", "trade_filter": "crossed = true AND direction IN ('Buy', 'Sell')", "quote_symbol_use": "not used; source field does not track historical quote transition", "candle_filter": "asset_class = 'outcome'", "warehouse": str(warehouse_path)}, indent=2) + "\n")
    print(json.dumps({"executions": str(exec_path), "lifecycle_events": str(lifecycle_path), "settlement_evidence": str(raw_settlement_path), "canonical_settlements": str(canonical_settlement_path), "outcome_registry": str(registry_path), "token_registry": str(token_registry_path), "warehouse": str(warehouse_path), "execution_rows": pl.scan_parquet(exec_path).select(pl.len()).collect().item(), "non_execution_rows": pl.scan_parquet(lifecycle_path).select(pl.len()).collect().item(), "verified_source_binary": canonical_settlements.filter(pl.col("status") == "verified_source_binary").height, "settlement_status_counts": canonical_settlements.group_by("status").len().to_dicts(), "outcome_candle_rows": pl.scan_parquet(output / "outcome_candles.parquet").select(pl.len()).collect().item(), "official_token_encoding_mismatches": pl.scan_parquet(token_registry_path).filter(~pl.col("encoding_verified")).select(pl.len()).collect().item()}, indent=2))


@app.command()
def forecasts(max_staleness_minutes: int = 1440, trailing_window_minutes: int = 60, data_dir: Path = ROOT) -> None:
    """Extract leakage-safe, settlement-relative observations from crossed trade records."""
    source = data_dir / "processed" / "executions.parquet"
    if not source.exists():
        raise typer.BadParameter("Run `hip4 normalize` first")
    schema = set(pl.scan_parquet(source).collect_schema().names())
    if "timestamp" not in schema or "price" not in schema or "outcome_id" not in schema or "outcome_side" not in schema:
        raise RuntimeError("Execution schema lacks fields required for forecasts")
    # Settlement-relative forecasts are retrospective. Equal-time executions are excluded.
    settlements = pl.scan_parquet(data_dir / "processed" / "settlements.parquet")
    trades = pl.scan_parquet(source)
    observations = extract_forecast_cohort(
        trades, settlements,
        max_staleness_minutes=max_staleness_minutes,
        trailing_window_minutes=trailing_window_minutes,
        candles=pl.scan_parquet(data_dir / "processed" / "outcome_candles.parquet"),
        token_registry=pl.scan_parquet(data_dir / "processed" / "outcome_tokens.parquet"),
    )
    out = data_dir / "processed" / "forecast_observations.parquet"
    observations.sink_parquet(out, compression="zstd")
    print(json.dumps({"file": str(out), "rows": pl.scan_parquet(out).select(pl.len()).collect().item(), "anchor": "first paired settlement payout event, retrospective", "horizons_minutes": DEFAULT_HORIZONS_MINUTES, "max_staleness_minutes": max_staleness_minutes, "label_policy": "verified only when both token sides have aligned, complementary binary payouts"}, indent=2))


@app.command()
def analytics(seed: int = 42, bootstrap_samples: int = 2000, data_dir: Path = ROOT) -> None:
    """Compute outcome-level calibration metrics and reproducible uncertainty summaries."""
    forecast_path = data_dir / "processed" / "forecast_observations.parquet"
    if not forecast_path.exists():
        raise typer.BadParameter("Run `hip4-research forecasts` first")
    summaries = evaluate_forecast_table(pl.read_parquet(forecast_path), seed=seed, bootstrap_samples=bootstrap_samples)
    request = _ingestion_request(data_dir) or {}
    for summary in summaries:
        summary.update({
            "dataset_revision": request.get("dataset_revisions", {}).get("hip4_fills", "unknown"),
            "methodology_version": METHODOLOGY_VERSION,
            "weighting": "equal weight per verified market outcome",
            "generation_time_utc": datetime.now(UTC).isoformat(),
        })
    manifest_path = data_dir / "manifests" / "analysis-summary.json"
    manifest_path.write_text(json.dumps(summaries, indent=2, allow_nan=False) + "\n")
    db_path = data_dir / "warehouse" / "hip4.duckdb"
    connection = duckdb.connect(str(db_path))
    connection.execute("CREATE OR REPLACE TABLE forecast_observations AS SELECT * FROM read_parquet(?)", [str(forecast_path)])
    connection.execute("CREATE OR REPLACE TABLE calibration_summaries AS SELECT * FROM read_json_auto(?)", [str(manifest_path)])
    connection.execute("CREATE TABLE IF NOT EXISTS recalibration_runs (run_id VARCHAR, model VARCHAR, horizon_minutes INTEGER, estimator VARCHAR, out_of_sample_outcomes INTEGER, dataset_revision VARCHAR, methodology_version VARCHAR)")
    connection.close()
    preferred = [row for row in summaries if row["estimator"] == "last_complement_normalized_execution"]
    print(json.dumps({"summary_file": str(manifest_path), "summary_rows": len(summaries), "warehouse": str(db_path), "sample_metric_rows": [{key: row[key] for key in ("horizon_minutes", "market_outcomes", "brier_score", "brier_ci_low", "brier_ci_high", "ece")} for row in preferred]}, indent=2, allow_nan=False))


@app.command()
def recalibrate(
    horizon_minutes: int = 60,
    estimator: str = "last_complement_normalized_execution",
    minimum_training_outcomes: int = 20,
    minimum_isotonic_outcomes: int = 50,
    seed: int = 42,
    bootstrap_samples: int = 2000,
    data_dir: Path = ROOT,
) -> None:
    """Run an expanding-window, out-of-sample probability recalibration experiment."""
    forecast_path = data_dir / "processed" / "forecast_observations.parquet"
    if not forecast_path.exists():
        raise typer.BadParameter("Run `hip4-research forecasts` first")
    request = _ingestion_request(data_dir) or {}
    revision = request.get("dataset_revisions", {}).get("hip4_fills", "unknown")
    rows = expanding_recalibration_runs(
        pl.read_parquet(forecast_path), horizon_minutes=horizon_minutes,
        estimator=estimator, minimum_training_outcomes=minimum_training_outcomes,
        minimum_isotonic_outcomes=minimum_isotonic_outcomes, seed=seed,
        bootstrap_samples=bootstrap_samples, dataset_revision=revision,
    )
    processed = data_dir / "processed"
    processed.mkdir(parents=True, exist_ok=True)
    output = processed / "recalibration_runs.parquet"
    if rows:
        pl.DataFrame(rows, strict=False).write_parquet(output, compression="zstd")
    warehouse = data_dir / "warehouse" / "hip4.duckdb"
    with duckdb.connect(str(warehouse)) as connection:
        exists = connection.execute("SELECT count(*) FROM information_schema.tables WHERE table_name = 'recalibration_runs'").fetchone()[0] > 0
        if rows:
            columns = {row[0] for row in connection.execute("SELECT column_name FROM information_schema.columns WHERE table_name = 'recalibration_runs'").fetchall()} if exists else set()
            if not exists or columns == {"run_id", "model", "horizon_minutes", "estimator", "out_of_sample_outcomes", "dataset_revision", "methodology_version"}:
                connection.execute("CREATE OR REPLACE TABLE recalibration_runs AS SELECT * FROM read_parquet(?)", [str(output)])
            else:
                parquet_schema = connection.execute("DESCRIBE SELECT * FROM read_parquet(?)", [str(output)]).fetchall()
                for column, data_type, *_ in parquet_schema:
                    if column not in columns:
                        connection.execute(f'ALTER TABLE recalibration_runs ADD COLUMN "{column}" {data_type}')
                table_columns = [row[0] for row in connection.execute("SELECT column_name FROM information_schema.columns WHERE table_name = 'recalibration_runs' ORDER BY ordinal_position").fetchall()]
                parquet_columns = {row[0] for row in parquet_schema}
                identifiers = ", ".join(f'"{column}"' for column in table_columns)
                expressions = ", ".join(f'"{column}"' if column in parquet_columns else f'NULL AS "{column}"' for column in table_columns)
                connection.execute("DELETE FROM recalibration_runs WHERE run_id = ?", [rows[0]["run_id"]])
                connection.execute(f"INSERT INTO recalibration_runs ({identifiers}) SELECT {expressions} FROM read_parquet(?)", [str(output)])
        elif not exists:
            connection.execute("CREATE OR REPLACE TABLE recalibration_runs (run_id VARCHAR, model VARCHAR, horizon_minutes INTEGER, estimator VARCHAR, out_of_sample_outcomes INTEGER, dataset_revision VARCHAR, methodology_version VARCHAR)")
    print(json.dumps({"run_id": rows[0]["run_id"] if rows else None, "rows": len(rows), "models": [row["model"] for row in rows], "minimum_training_outcomes": minimum_training_outcomes, "saved_to": str(output) if rows else None, "warehouse": str(warehouse)}, indent=2, allow_nan=False))


@app.command()
def settlements(data_dir: Path = ROOT) -> None:
    """Rebuild canonical outcome-level settlement audit decisions from raw evidence."""
    source = data_dir / "processed" / "settlement_evidence.parquet"
    if not source.exists():
        raise typer.BadParameter("Run `hip4-research normalize` first")
    audited = reconstruct_settlements(pl.read_parquet(source))
    output = data_dir / "processed" / "settlements.parquet"
    audited.write_parquet(output, compression="zstd")
    warehouse = data_dir / "warehouse" / "hip4.duckdb"
    if warehouse.exists():
        with duckdb.connect(str(warehouse)) as connection:
            connection.execute("CREATE OR REPLACE TABLE settlements AS SELECT * FROM read_parquet(?)", [str(output)])
    print(json.dumps({"file": str(output), "outcomes": audited.height, "statuses": audited.group_by("status").len().to_dicts()}, indent=2))


@app.command()
def validate(data_dir: Path = ROOT) -> None:
    """Check ingestion, outcome identity, settlement, and leakage invariants."""
    processed = data_dir / "processed"
    required = ["executions.parquet", "lifecycle_events.parquet", "settlements.parquet", "forecast_observations.parquet", "outcome_candles.parquet", "outcome_tokens.parquet"]
    missing = [name for name in required if not (processed / name).exists()]
    if missing:
        raise typer.BadParameter(f"Missing processed artifacts: {missing}; run normalization, settlements, and forecasts")
    executions = pl.scan_parquet(processed / "executions.parquet")
    bad_execution_count = executions.filter(~pl.col("crossed") | ~pl.col("direction").is_in(["Buy", "Sell"]) | ~pl.col("execution_price").is_between(0, 1, closed="both")).select(pl.len()).collect().item()
    bad_label_count = pl.scan_parquet(processed / "settlements.parquet").filter((pl.col("settlement_label").is_not_null()) != (pl.col("status") == "verified_source_binary")).select(pl.len()).collect().item()
    forecasts = pl.scan_parquet(processed / "forecast_observations.parquet")
    bad_cutoff_count = forecasts.filter(pl.col("observation_timestamp").is_not_null() & ((pl.col("observation_timestamp") > pl.col("cutoff")) | (pl.col("observation_timestamp") >= pl.col("settlement_time")) | (pl.col("staleness") < pl.duration(microseconds=0)))).select(pl.len()).collect().item()
    bad_probability_count = forecasts.filter(pl.col("affirmative_probability").is_not_null() & ~pl.col("affirmative_probability").is_between(0, 1, closed="both")).select(pl.len()).collect().item()
    bad_eligibility_count = forecasts.filter((pl.col("eligibility_status") == "eligible") != pl.col("affirmative_probability").is_not_null()).select(pl.len()).collect().item()
    candle_class_count = pl.scan_parquet(processed / "outcome_candles.parquet").filter(pl.col("asset_class") != "outcome").select(pl.len()).collect().item()
    token_encoding_count = pl.scan_parquet(processed / "outcome_tokens.parquet").filter(~pl.col("encoding_verified")).select(pl.len()).collect().item()
    report = {"execution_filter_violations": bad_execution_count, "settlement_label_status_violations": bad_label_count, "forecast_cutoff_violations": bad_cutoff_count, "out_of_range_probabilities": bad_probability_count, "eligibility_status_violations": bad_eligibility_count, "non_outcome_candles": candle_class_count, "token_encoding_mismatches": token_encoding_count}
    failed = {name: count for name, count in report.items() if count}
    report["passed"] = not failed
    print(json.dumps(report, indent=2))
    if failed:
        raise typer.Exit(code=1)


if __name__ == "__main__":
    app()


def main() -> None:
    app()
