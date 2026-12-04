from __future__ import annotations

import polars as pl

DEFAULT_HORIZONS_MINUTES = [0, 1, 5, 15, 30, 60, 240, 720, 1440, 4320, 10080, 20160, 43200, 129600]


def _one_asof(trades: pl.LazyFrame, cohort: pl.LazyFrame, estimator: str, *, side: str | None = None, complement: bool = False) -> pl.LazyFrame:
    base = trades
    if side is not None:
        base = base.filter(pl.col("outcome_side") == side)
    probability = pl.col("execution_price")
    if complement:
        probability = pl.when(pl.col("outcome_side") == "NO").then(1 - probability).otherwise(probability)
    base = base.select("outcome_id", pl.col("event_timestamp").alias("observation_timestamp"), probability.alias("affirmative_probability"), pl.col("source_record_id").alias("source_record_id"))
    candidates = base.join(cohort.select("outcome_id", "settlement_time", "cutoff", "settlement_label", "anchor_type", "horizon_minutes"), on="outcome_id", how="inner")
    candidates = candidates.filter((pl.col("observation_timestamp") <= pl.col("cutoff")) & (pl.col("observation_timestamp") < pl.col("settlement_time")))
    last = candidates.sort("observation_timestamp").group_by("outcome_id", "settlement_time", "cutoff", "settlement_label", "anchor_type", "horizon_minutes").agg(
        pl.col("observation_timestamp").last(), pl.col("affirmative_probability").last(), pl.col("source_record_id").last(),
    ).with_columns(pl.lit(estimator).alias("estimator"))
    return last


def _window_aggregate(trades: pl.LazyFrame, cohort: pl.LazyFrame, estimator: str, *, window_minutes: int, kind: str) -> pl.LazyFrame:
    probability = pl.when(pl.col("outcome_side") == "NO").then(1 - pl.col("execution_price")).otherwise(pl.col("execution_price"))
    candidates = trades.select("outcome_id", "outcome_side", "event_timestamp", "execution_price", "quantity", "source_record_id").join(
        cohort.select("outcome_id", "settlement_time", "cutoff", "settlement_label", "anchor_type", "horizon_minutes"), on="outcome_id", how="inner"
    ).filter(
        (pl.col("event_timestamp") <= pl.col("cutoff")) &
        (pl.col("event_timestamp") >= pl.col("cutoff") - pl.duration(minutes=window_minutes)) &
        (pl.col("event_timestamp") < pl.col("settlement_time")) &
        (pl.col("quantity") > 0)
    ).with_columns(probability.alias("affirmative_probability"))
    group = candidates.group_by("outcome_id", "settlement_time", "cutoff", "settlement_label", "anchor_type", "horizon_minutes")
    if kind == "vwap":
        aggregated = group.agg(
            ((pl.col("affirmative_probability") * pl.col("quantity")).sum() / pl.col("quantity").sum()).alias("affirmative_probability"),
            pl.col("event_timestamp").max().alias("observation_timestamp"),
            pl.col("source_record_id").sort_by("event_timestamp").last().alias("source_record_id"),
        )
    else:
        aggregated = group.agg(
            pl.col("affirmative_probability").median().alias("affirmative_probability"),
            pl.col("event_timestamp").max().alias("observation_timestamp"),
            pl.col("source_record_id").sort_by("event_timestamp").last().alias("source_record_id"),
        )
    return aggregated.with_columns(pl.lit(estimator).alias("estimator"))


def _completed_candle_close(candles: pl.LazyFrame, token_registry: pl.LazyFrame, cohort: pl.LazyFrame) -> pl.LazyFrame:
    mapping = token_registry.filter((pl.col("outcome_side") == "YES") & pl.col("encoding_verified")).select(
        pl.col("coin").alias("coin"), "outcome_id"
    )
    candidates = candles.select(
        "coin", pl.col("minute").alias("candle_start"), pl.col("close").cast(pl.Float64).alias("affirmative_probability"),
    ).join(mapping, on="coin", how="inner").join(
        cohort.select("outcome_id", "settlement_time", "cutoff", "settlement_label", "anchor_type", "horizon_minutes"), on="outcome_id", how="inner"
    ).with_columns((pl.col("candle_start") + pl.duration(minutes=1)).alias("observation_timestamp")).filter(
        (pl.col("observation_timestamp") <= pl.col("cutoff")) & (pl.col("observation_timestamp") < pl.col("settlement_time"))
    )
    return candidates.sort("observation_timestamp").group_by(
        "outcome_id", "settlement_time", "cutoff", "settlement_label", "anchor_type", "horizon_minutes"
    ).agg(
        pl.col("observation_timestamp").last(), pl.col("affirmative_probability").last(),
        pl.col("candle_start").last().cast(pl.String).alias("source_record_id"),
    ).with_columns(pl.lit("completed_affirmative_candle_close").alias("estimator"))


def extract_forecast_cohort(
    executions: pl.LazyFrame,
    settlements: pl.LazyFrame,
    *,
    horizons_minutes: list[int] = DEFAULT_HORIZONS_MINUTES,
    max_staleness_minutes: int = 1440,
    trailing_window_minutes: int = 60,
    candles: pl.LazyFrame | None = None,
    token_registry: pl.LazyFrame | None = None,
) -> pl.LazyFrame:
    """Extract point-in-time trade-based forecasts for verified binary settlements.

    The settlement-relative rows are explicitly retrospective. Eligibility is
    strictly before settlement and at or before the horizon cutoff. Per-market
    matches are backward-looking; missing and stale observations remain rows with
    null probability and an explicit status.
    """
    if any(value < 0 for value in horizons_minutes):
        raise ValueError("horizons must be non-negative minutes")
    if max_staleness_minutes < 0 or trailing_window_minutes < 1:
        raise ValueError("staleness must be non-negative and window positive")
    verified = settlements.filter(pl.col("status") == "verified_source_binary").select(
        "outcome_id", "settlement_time", "settlement_label", pl.lit("first_verified_settlement").alias("anchor_type")
    )
    outputs = []
    for horizon in horizons_minutes:
        cohort = verified.with_columns(
            (pl.col("settlement_time") - pl.duration(minutes=horizon)).alias("cutoff"),
            pl.lit(horizon).cast(pl.Int64).alias("horizon_minutes"),
        )
        estimator_names = [
            "last_native_affirmative_execution", "last_complement_normalized_execution",
            f"trailing_{trailing_window_minutes}m_vwap", f"trailing_{trailing_window_minutes}m_median",
        ]
        candidates = [
            _one_asof(executions, cohort, "last_native_affirmative_execution", side="YES"),
            _one_asof(executions, cohort, "last_complement_normalized_execution", complement=True),
            _window_aggregate(executions, cohort, f"trailing_{trailing_window_minutes}m_vwap", window_minutes=trailing_window_minutes, kind="vwap"),
            _window_aggregate(executions, cohort, f"trailing_{trailing_window_minutes}m_median", window_minutes=trailing_window_minutes, kind="median"),
        ]
        if candles is not None and token_registry is not None:
            candidates.append(_completed_candle_close(candles, token_registry, cohort))
            estimator_names.append("completed_affirmative_candle_close")
        candidate_rows = pl.concat(candidates, how="diagonal_relaxed")
        all_rows = pl.concat([cohort.with_columns(pl.lit(method).alias("estimator")) for method in estimator_names], how="vertical")
        joined = all_rows.join(candidate_rows, on=["outcome_id", "settlement_time", "cutoff", "settlement_label", "anchor_type", "horizon_minutes", "estimator"], how="left")
        joined = joined.with_columns((pl.col("cutoff") - pl.col("observation_timestamp")).alias("staleness"))
        joined = joined.with_columns(
            pl.when(pl.col("observation_timestamp").is_null()).then(pl.lit("missing"))
            .when(pl.col("staleness") > pl.duration(minutes=max_staleness_minutes)).then(pl.lit("stale"))
            .otherwise(pl.lit("eligible")).alias("eligibility_status")
        ).with_columns(
            pl.when(pl.col("eligibility_status") != "eligible").then(None).otherwise(pl.col("affirmative_probability")).alias("affirmative_probability")
        )
        outputs.append(joined)
    return pl.concat(outputs, how="vertical_relaxed").sort("outcome_id", "horizon_minutes", "estimator")
