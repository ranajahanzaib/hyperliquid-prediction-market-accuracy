from __future__ import annotations

import math
import warnings
from collections.abc import Sequence

import numpy as np
import polars as pl
import statsmodels.api as sm
from sklearn.metrics import (
    average_precision_score,
    balanced_accuracy_score,
    roc_auc_score,
)
from statsmodels.tools.sm_exceptions import (
    PerfectSeparationError,
    PerfectSeparationWarning,
)

from hip4_research.analytics import (
    brier_score,
    brier_skill_score,
    calibration_buckets,
    expected_calibration_error,
    log_loss,
)


def evaluate_binary_cohort(
    probabilities: Sequence[float],
    outcomes: Sequence[int],
    *,
    bins: int = 10,
    seed: int = 42,
    bootstrap_samples: int = 2000,
) -> dict[str, float | int | None | list[dict]]:
    """Calculate outcome-weighted metrics and deterministic outcome bootstrap."""
    p = np.asarray(probabilities, dtype=float)
    y_input = np.asarray(outcomes, dtype=float)
    bs = brier_score(p, y_input)
    y = y_input.astype(int)
    if p.size == 0:
        return {"n": 0, "brier_score": None, "brier_skill_score_50": None, "log_loss": None, "ece": None, "directional_accuracy": None, "directional_coverage": None, "balanced_accuracy": None, "brier_ci_low": None, "brier_ci_high": None, "buckets": []}
    if p.size != y.size:
        raise ValueError("probabilities and outcomes must be equally sized")
    base_rate = float(y.mean())
    clipped = np.clip(p, 1e-15, 1 - 1e-15)
    signed_error = float(np.mean(y - p))
    bucket_rows = calibration_buckets(p, y, bins=bins)
    mce = max((abs(row.observed_rate - row.mean_probability) for row in bucket_rows), default=None)
    rmse_calibration = math.sqrt(sum(row.count / len(p) * (row.observed_rate - row.mean_probability) ** 2 for row in bucket_rows))
    reliability = sum(row.count / len(p) * (row.observed_rate - row.mean_probability) ** 2 for row in bucket_rows)
    resolution = sum(row.count / len(p) * (row.observed_rate - base_rate) ** 2 for row in bucket_rows)
    uncertainty = base_rate * (1 - base_rate)
    decisive = p != 0.5
    binary_predictions = (p[decisive] > 0.5).astype(int)
    decisive_outcomes = y[decisive]
    both_classes = np.unique(y).size == 2
    auc = float(roc_auc_score(y, p)) if both_classes else None
    pr_auc = float(average_precision_score(y, p)) if both_classes else None
    balanced = (
        float(balanced_accuracy_score(decisive_outcomes, binary_predictions))
        if np.unique(decisive_outcomes).size == 2
        else None
    )
    logit_p = np.log(clipped / (1 - clipped))
    try:
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            glm = sm.GLM(y, sm.add_constant(logit_p, has_constant="add"), family=sm.families.Binomial()).fit()
        if any(issubclass(item.category, PerfectSeparationWarning) for item in caught) or glm.params.size != 2 or not np.all(np.isfinite(glm.params)):
            raise ValueError("calibration regression is unstable or separated")
        calibration_intercept = float(glm.params[0])
        calibration_slope = float(glm.params[1])
    except (ValueError, np.linalg.LinAlgError, PerfectSeparationError, IndexError):
        calibration_intercept, calibration_slope = None, None
    rng = np.random.default_rng(seed)
    if bootstrap_samples > 0 and p.size > 1:
        squared_errors = np.square(p - y)
        bootstrap_brier = np.empty(bootstrap_samples, dtype=float)
        batch_size = min(128, bootstrap_samples)
        for start in range(0, bootstrap_samples, batch_size):
            stop = min(start + batch_size, bootstrap_samples)
            sample_indices = rng.integers(0, p.size, size=(stop - start, p.size), dtype=np.int32)
            bootstrap_brier[start:stop] = squared_errors[sample_indices].mean(axis=1)
        ci_low, ci_high = np.quantile(bootstrap_brier, [0.025, 0.975]).tolist()
    else:
        ci_low = ci_high = None
    bucket_dicts = [
        {"lower": row.lower, "upper": row.upper, "n": row.count, "mean_probability": row.mean_probability,
         "observed_rate": row.observed_rate, "ci_low": row.ci_low, "ci_high": row.ci_high}
        for row in bucket_rows
    ]
    return {
        "n": int(p.size), "event_base_rate": base_rate, "brier_score": bs,
        "brier_skill_score_50": brier_skill_score(p, y, reference_probability=0.5),
        "log_loss": log_loss(p, y, epsilon=1e-15), "log_loss_epsilon": 1e-15,
        "ece": expected_calibration_error(p, y, bins=bins), "ece_bins": bins,
        "max_calibration_error": mce, "mean_signed_calibration_error": signed_error,
        "rmse_calibration": rmse_calibration, "mean_absolute_probability_error": float(np.abs(p - y).mean()),
        "directional_accuracy": float((binary_predictions == decisive_outcomes).mean()) if decisive.any() else None,
        "directional_coverage": float(decisive.mean()), "balanced_accuracy": balanced,
        "roc_auc": auc, "precision_recall_auc": pr_auc,
        "calibration_intercept": calibration_intercept, "calibration_slope": calibration_slope,
        "forecast_sharpness_std": float(p.std()),
        "forecast_entropy": float(np.mean(-(clipped * np.log2(clipped) + (1 - clipped) * np.log2(1 - clipped)))),
        "brier_decomposition_approx": {"reliability": reliability, "resolution": resolution, "uncertainty": uncertainty,
                                        "approx_brier": reliability - resolution + uncertainty,
                                        "approximation_error": float(bs - (reliability - resolution + uncertainty))},
        "brier_ci_low": ci_low, "brier_ci_high": ci_high, "bootstrap_seed": seed,
        "bootstrap_samples": bootstrap_samples, "buckets": bucket_dicts,
    }


def evaluate_forecast_table(forecasts: pl.DataFrame, *, seed: int = 42, bootstrap_samples: int = 2000) -> list[dict]:
    """Create one summary per estimator/horizon from eligible independent outcomes."""
    required = {"outcome_id", "horizon_minutes", "estimator", "eligibility_status", "affirmative_probability", "settlement_label"}
    if missing := sorted(required - set(forecasts.columns)):
        raise ValueError(f"Forecast table missing required fields: {missing}")
    summaries = []
    for group in forecasts.partition_by(["horizon_minutes", "estimator"], as_dict=True).values():
        eligible = group.filter((pl.col("eligibility_status") == "eligible") & pl.col("settlement_label").is_not_null())
        if eligible["outcome_id"].n_unique() != eligible.height:
            raise ValueError("A calibration cohort must contain one observation per independent outcome")
        stats = evaluate_binary_cohort(eligible["affirmative_probability"].to_list(), eligible["settlement_label"].to_list(), seed=seed, bootstrap_samples=bootstrap_samples)
        summaries.append({
            "horizon_minutes": int(group[0, "horizon_minutes"]), "estimator": group[0, "estimator"],
            "anchor_type": group[0, "anchor_type"], "market_outcomes": stats["n"],
            "independent_event_count": None, "bootstrap_unit": "market_outcome; parent event clustering unavailable",
            "missing_observations": group.filter(pl.col("eligibility_status") == "missing").height,
            "stale_observations": group.filter(pl.col("eligibility_status") == "stale").height,
            **stats,
        })
    return sorted(summaries, key=lambda row: (row["horizon_minutes"], row["estimator"]))
