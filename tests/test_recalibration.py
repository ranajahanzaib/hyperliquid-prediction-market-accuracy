from datetime import UTC, datetime, timedelta

import polars as pl

from hip4_research.recalibration import expanding_recalibration_runs


def test_expanding_recalibration_uses_only_labels_known_before_test_day() -> None:
    day_one = datetime(2026, 5, 1, tzinfo=UTC)
    rows = []
    labels = [0, 1, 0, 1, 1, 0]
    for index, label in enumerate(labels):
        settlement_day = day_one + timedelta(days=index // 2)
        rows.append({
            "outcome_id": index,
            "settlement_time": settlement_day + timedelta(hours=12),
            "settlement_label": label,
            "cutoff": settlement_day + timedelta(hours=10),
            "horizon_minutes": 60,
            "estimator": "last_complement_normalized_execution",
            "affirmative_probability": 0.2 if label == 0 else 0.8,
            "eligibility_status": "eligible",
        })

    result = expanding_recalibration_runs(
        pl.DataFrame(rows), minimum_training_outcomes=2,
        minimum_isotonic_outcomes=2, bootstrap_samples=0,
    )

    assert {row["model"] for row in result} == {"original", "expanding_base_rate", "logistic", "isotonic"}
    for row in result:
        assert row["out_of_sample_outcomes"] == 4
        assert row["training_outcomes_min"] == 2
        assert row["training_outcomes_max"] == 4
        assert row["comparison_cohort_outcomes"] == row["out_of_sample_outcomes"]
        assert row["original_brier_score_same_cohort"] is not None
        assert row["brier_score_delta_vs_original"] is not None
        assert row["configuration"]["training_cutoff"] == "settlement_time strictly before UTC test-day start"


def test_recalibration_returns_no_run_without_two_historical_classes() -> None:
    start = datetime(2026, 5, 1, tzinfo=UTC)
    frame = pl.DataFrame({
        "outcome_id": [1, 2, 3],
        "settlement_time": [start + timedelta(days=i, hours=12) for i in range(3)],
        "settlement_label": [1, 1, 1],
        "cutoff": [start + timedelta(days=i, hours=10) for i in range(3)],
        "horizon_minutes": [60, 60, 60],
        "estimator": ["last_complement_normalized_execution"] * 3,
        "affirmative_probability": [0.7, 0.8, 0.9],
        "eligibility_status": ["eligible"] * 3,
    })

    result = expanding_recalibration_runs(
        frame, minimum_training_outcomes=2, minimum_isotonic_outcomes=2,
        bootstrap_samples=0,
    )

    assert result == []
