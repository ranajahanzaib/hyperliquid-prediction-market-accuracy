import pytest

from hip4_research.analytics import (
    brier_score,
    calibration_buckets,
    expected_calibration_error,
    log_loss,
)
from hip4_research.evaluation import evaluate_binary_cohort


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

