from datetime import UTC, datetime, timedelta

import polars as pl

from hip4_research.forecasts import extract_forecast_cohort

SETTLEMENT = datetime(2026, 5, 10, 12, 0, tzinfo=UTC)


def test_backward_cutoff_excludes_future_and_settlement_equal_timestamp():
    cutoff = SETTLEMENT - timedelta(minutes=5)
    rows = [
        {"outcome_id": 4, "outcome_side": "YES", "event_timestamp": cutoff - timedelta(minutes=2), "execution_price": 0.4, "quantity": 1.0, "source_record_id": "old"},
        {"outcome_id": 4, "outcome_side": "NO", "event_timestamp": cutoff, "execution_price": 0.3, "quantity": 1.0, "source_record_id": "at-cutoff"},
        {"outcome_id": 4, "outcome_side": "YES", "event_timestamp": cutoff + timedelta(seconds=1), "execution_price": 0.99, "quantity": 1.0, "source_record_id": "future"},
        {"outcome_id": 4, "outcome_side": "YES", "event_timestamp": SETTLEMENT, "execution_price": 1.0, "quantity": 1.0, "source_record_id": "settlement-tie"},
    ]
    executions = pl.DataFrame(rows).lazy()
    settlements = pl.DataFrame({
        "outcome_id": [4], "settlement_time": [SETTLEMENT], "settlement_label": [1], "status": ["verified_source_binary"]
    }).lazy()
    result = extract_forecast_cohort(executions, settlements, horizons_minutes=[5], max_staleness_minutes=10).collect()
    row = result.filter(pl.col("estimator") == "last_complement_normalized_execution").row(0, named=True)
    assert row["source_record_id"] == "at-cutoff"
    assert row["affirmative_probability"] == 0.7
    assert row["observation_timestamp"] == cutoff
    assert row["eligibility_status"] == "eligible"


def test_old_observation_is_marked_stale_and_probability_hidden():
    executions = pl.DataFrame([{
        "outcome_id": 4, "outcome_side": "YES", "event_timestamp": SETTLEMENT - timedelta(hours=4), "execution_price": 0.8, "quantity": 2.0, "source_record_id": "stale"
    }]).lazy()
    settlements = pl.DataFrame({
        "outcome_id": [4], "settlement_time": [SETTLEMENT], "settlement_label": [0], "status": ["verified_source_binary"]
    }).lazy()
    result = extract_forecast_cohort(executions, settlements, horizons_minutes=[5], max_staleness_minutes=15).collect()
    row = result.filter(pl.col("estimator") == "last_native_affirmative_execution").row(0, named=True)
    assert row["eligibility_status"] == "stale"
    assert row["affirmative_probability"] is None


def test_unverified_settlement_is_not_in_forecast_cohort():
    executions = pl.DataFrame(schema={
        "outcome_id": pl.UInt32, "outcome_side": pl.String, "event_timestamp": pl.Datetime("us", "UTC"),
        "execution_price": pl.Float64, "quantity": pl.Float64, "source_record_id": pl.String,
    }).lazy()
    settlements = pl.DataFrame({
        "outcome_id": [4], "settlement_time": [SETTLEMENT], "settlement_label": [None], "status": ["insufficient_evidence"]
    }).lazy()
    result = extract_forecast_cohort(executions, settlements, horizons_minutes=[5]).collect()
    assert result.is_empty()


def test_completed_candle_must_end_by_cutoff_and_token_encoding_be_verified():
    executions = pl.DataFrame(schema={
        "outcome_id": pl.UInt32, "outcome_side": pl.String, "event_timestamp": pl.Datetime("us", "UTC"),
        "execution_price": pl.Float64, "quantity": pl.Float64, "source_record_id": pl.String,
    }).lazy()
    settlements = pl.DataFrame({
        "outcome_id": [4], "settlement_time": [SETTLEMENT], "settlement_label": [1], "status": ["verified_source_binary"]
    }).lazy()
    candles = pl.DataFrame({
        "coin": ["#40", "#40", "#40"],
        "minute": [SETTLEMENT - timedelta(minutes=7), SETTLEMENT - timedelta(minutes=6), SETTLEMENT - timedelta(minutes=5)],
        "close": [0.45, 0.52, 0.99],
    }).lazy()
    tokens = pl.DataFrame({
        "coin": ["#40"], "outcome_id": [4], "outcome_side": ["YES"], "encoding_verified": [True]
    }).lazy()
    result = extract_forecast_cohort(executions, settlements, horizons_minutes=[5], candles=candles, token_registry=tokens).collect()
    row = result.filter(pl.col("estimator") == "completed_affirmative_candle_close").row(0, named=True)
    assert row["affirmative_probability"] == 0.52
    assert row["observation_timestamp"] == SETTLEMENT - timedelta(minutes=5)
