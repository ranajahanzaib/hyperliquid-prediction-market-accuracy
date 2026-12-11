from datetime import UTC, datetime, timedelta

import polars as pl
import pytest

from hip4_research.analytics import (
    BUCKET_PRESETS,
    brier_score,
    brier_skill_score,
    brier_skill_score_expanding,
    calibration_buckets,
    expanding_base_rate_baselines,
    expected_calibration_error,
    log_loss,
)
from hip4_research.evaluation import evaluate_binary_cohort, evaluate_forecast_table


def test_brier_score_reference_fixture():
    assert brier_score([0.9, 0.7, 0.4, 0.1], [1, 0, 1, 0]) == pytest.approx(0.2175)


def test_empty_scores_are_undefined():
    assert brier_score([], []) is None
    assert expected_calibration_error([], []) is None


def test_probability_and_label_validation():
    with pytest.raises(ValueError):
        brier_score([1.1], [1])
    with pytest.raises(ValueError):
        brier_score([0.5], [2])
    with pytest.raises(ValueError):
        evaluate_binary_cohort([0.8], [0.5], bootstrap_samples=0)


def test_empty_buckets_are_omitted_and_edges_included():
    buckets = calibration_buckets([0.0, 1.0], [0, 1], bins=10)
    assert len(buckets) == 2
    assert buckets[0].count == buckets[1].count == 1


def test_binomial_intervals_use_the_documented_wilson_method():
    bucket = calibration_buckets([0.05] * 10, [0] * 10, bins=10)[0]
    assert bucket.ci_low == 0
    assert bucket.ci_high == pytest.approx(0.2775, abs=0.0002)


def test_log_loss_discloses_safe_clipping_and_is_finite():
    assert log_loss([0, 1], [1, 0]) > 30


def test_summary_has_reproducible_outcome_bootstrap_and_undefined_single_class_auc():
    result = evaluate_binary_cohort([0.9, 0.7, 0.4, 0.1], [1, 0, 1, 0], bootstrap_samples=200)
    assert result["brier_score"] == pytest.approx(0.2175)
    assert result["brier_ci_low"] == evaluate_binary_cohort([0.9, 0.7, 0.4, 0.1], [1, 0, 1, 0], bootstrap_samples=200)["brier_ci_low"]
    assert result["roc_auc"] == pytest.approx(0.75)
    single_class = evaluate_binary_cohort([0.1, 0.2], [0, 0], bootstrap_samples=100)
    assert single_class["roc_auc"] is None
    assert single_class["balanced_accuracy"] is None


def test_exact_probability_ties_are_omitted_from_directional_scores():
    result = evaluate_binary_cohort([0.5, 0.9, 0.1], [1, 1, 0], bootstrap_samples=0)
    assert result["directional_accuracy"] == 1
    assert result["directional_coverage"] == pytest.approx(2 / 3)
    assert result["balanced_accuracy"] == 1
    all_tied = evaluate_binary_cohort([0.5, 0.5], [1, 0], bootstrap_samples=0)
    assert all_tied["directional_accuracy"] is None
    assert all_tied["directional_coverage"] == 0


def test_bucket_presets_and_quantile_and_custom_binning():
    assert BUCKET_PRESETS == (5, 10, 20, 50)
    probs = [0.05, 0.15, 0.25, 0.35, 0.65, 0.75, 0.85, 1.0]
    outcomes = [0, 0, 0, 1, 0, 1, 1, 1]
    for preset in BUCKET_PRESETS:
        res = evaluate_binary_cohort(probs, outcomes, bins=preset, bootstrap_samples=0)
        assert res["ece_bins"] == preset
        assert sum(b["n"] for b in res["buckets"]) == len(probs)

    q_buckets = calibration_buckets([0.1, 0.1, 0.4, 0.8, 1.0], [0, 0, 1, 1, 1], bins=4, binning="quantile")
    assert q_buckets[0].lower >= 0.0
    assert q_buckets[-1].upper == 1.0
    assert sum(b.count for b in q_buckets) == 5

    c_buckets = calibration_buckets([0.1, 0.5, 0.9, 1.0], [0, 1, 1, 1], binning="custom", bin_edges=[0.0, 0.3, 0.7, 1.0])
    assert [(b.lower, b.upper, b.count) for b in c_buckets] == [(0.0, 0.3, 1), (0.3, 0.7, 1), (0.7, 1.0, 2)]

    with pytest.raises(ValueError):
        calibration_buckets([0.5], [1], binning="custom", bin_edges=[0.0, 0.9])
    with pytest.raises(ValueError):
        calibration_buckets([0.5], [1], binning="unknown")


def test_expanding_base_rate_bss_has_no_lookahead():
    t0 = datetime(2026, 5, 1, tzinfo=UTC)
    settlements = [t0, t0 + timedelta(days=1), t0 + timedelta(days=2), t0 + timedelta(days=3)]
    cutoffs = [t - timedelta(hours=1) for t in settlements]
    outcomes = [1, 0, 1, 0]
    probs = [0.8, 0.2, 0.7, 0.3]

    baselines, coverage = expanding_base_rate_baselines(outcomes, settlements, cutoffs)
    assert coverage == pytest.approx(0.75)
    assert baselines[0] != baselines[0]  # NaN: no prior settled outcomes
    assert baselines[1] == pytest.approx(1.0)
    assert baselines[2] == pytest.approx(0.5)
    assert baselines[3] == pytest.approx(2 / 3)

    bss_exp, exp_cov = brier_skill_score_expanding(probs, outcomes, settlements, evaluation_times=cutoffs)
    assert exp_cov == pytest.approx(0.75)
    # Valid indices: 1, 2, 3 -> model SE: [0.04, 0.09, 0.09] avg=0.22/3; ref SE: [1.0, 0.25, 4/9] avg=61/108
    expected_bss = 1.0 - (0.22 / 3.0) / ((1.0 + 0.25 + 4.0 / 9.0) / 3.0)
    assert bss_exp == pytest.approx(expected_bss)

    # Same settlement timestamp for all -> no prior outcomes -> undefined
    same_bss, same_cov = brier_skill_score_expanding(probs, outcomes, [t0] * 4, evaluation_times=[t0] * 4)
    assert same_bss is None
    assert same_cov == 0.0


def test_volume_weighting_and_forecast_table_integration():
    probs = [0.2, 0.8]
    outcomes = [0, 1]
    weights = [1.0, 3.0]
    assert brier_score(probs, outcomes, weights=weights) == pytest.approx(0.04)
    assert brier_skill_score(probs, outcomes, reference_probability=0.5, weights=weights) == pytest.approx(1 - 0.04 / 0.25)
    assert expected_calibration_error(probs, outcomes, bins=10, weights=weights) == pytest.approx(0.2)
    assert log_loss(probs, outcomes, weights=weights) == pytest.approx(0.2231435513142097, abs=1e-6)

    res = evaluate_binary_cohort(
        probs, outcomes, weights=weights, weighting="pre_cutoff_volume", bootstrap_samples=100,
    )
    assert res["weighting"] == "pre_cutoff_volume"
    assert res["effective_sample_size"] == pytest.approx(16.0 / 10.0)
    assert res["brier_score"] == pytest.approx(0.04)

    t0 = datetime(2026, 5, 1, tzinfo=UTC)
    df = pl.DataFrame({
        "outcome_id": [1, 2, 3],
        "horizon_minutes": [60, 60, 60],
        "estimator": ["last_complement_normalized_execution"] * 3,
        "anchor_type": ["first_verified_settlement"] * 3,
        "eligibility_status": ["eligible", "eligible", "eligible"],
        "affirmative_probability": [0.8, 0.2, 0.9],
        "settlement_label": [1, 0, 1],
        "settlement_time": [t0, t0 + timedelta(days=1), t0 + timedelta(days=2)],
        "cutoff": [t0 - timedelta(hours=1), t0 + timedelta(hours=23), t0 + timedelta(hours=47)],
        "pre_cutoff_volume": [10.0, 20.0, 30.0],
    })
    summaries = evaluate_forecast_table(df, bins=5, binning="quantile", weighting="pre_cutoff_volume", bootstrap_samples=50)
    assert len(summaries) == 1
    assert summaries[0]["weighting"] == "pre_cutoff_volume"
    assert summaries[0]["ece_binning"] == "quantile"
    assert summaries[0]["brier_skill_score_expanding"] is not None
    assert summaries[0]["expanding_baseline_coverage"] == pytest.approx(2 / 3)

    with pytest.raises(ValueError):
        brier_score([0.5], [1], weights=[-1.0])
    with pytest.raises(ValueError):
        brier_score([0.5], [1], weights=[0.0])

