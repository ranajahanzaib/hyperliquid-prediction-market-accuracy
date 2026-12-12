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
    BUCKET_PRESETS,
    brier_score,
    brier_skill_score,
    brier_skill_score_expanding,
    calibration_buckets,
    expected_calibration_error,
    log_loss,
)


def evaluate_binary_cohort(
    probabilities: Sequence[float],
    outcomes: Sequence[int],
    *,
    bins: int = 10,
    binning: str = "equal_width",
    bin_edges: Sequence[float] | None = None,
    weights: Sequence[float] | None = None,
    weighting: str = "outcome",
    settlement_times: Sequence[object] | None = None,
    evaluation_times: Sequence[object] | None = None,
    seed: int = 42,
    bootstrap_samples: int = 2000,
) -> dict[str, float | int | str | None | list[dict]]:
    """Calculate weighted or outcome-weighted metrics and deterministic bootstrap CIs."""
    p = np.asarray(probabilities, dtype=float)
    y_input = np.asarray(outcomes, dtype=float)
    bs = brier_score(p, y_input, weights=weights)
    y = y_input.astype(int)
    w = None if weights is None else np.asarray(weights, dtype=float)
    active_weighting = weighting if w is None else ("custom" if weighting == "outcome" else weighting)
    if p.size == 0:
        return {
            "n": 0, "effective_sample_size": 0.0, "weighting": active_weighting,
            "brier_score": None, "brier_skill_score_50": None,
            "brier_skill_score_expanding": None, "expanding_baseline_coverage": 0.0,
            "brier_skill_score_climatology": None,
            "log_loss": None, "ece": None, "ece_binning": binning, "ece_bins": bins,
            "directional_accuracy": None, "directional_coverage": None,
            "balanced_accuracy": None, "brier_ci_low": None, "brier_ci_high": None, "buckets": [],
        }
    if p.size != y.size:
        raise ValueError("probabilities and outcomes must be equally sized")

    total_weight = float(p.size) if w is None else float(np.sum(w))
    n_eff = float(p.size) if w is None else (total_weight * total_weight) / float(np.sum(w * w))
    base_rate = float(y.mean()) if w is None else float(np.average(y, weights=w))
    clipped = np.clip(p, 1e-15, 1 - 1e-15)
    signed_error = float(np.mean(y - p)) if w is None else float(np.average(y - p, weights=w))
    bucket_rows = calibration_buckets(
        p, y, bins=bins, binning=binning, bin_edges=bin_edges, weights=w,
    )
    mce = max((abs(row.observed_rate - row.mean_probability) for row in bucket_rows), default=None)
    rmse_calibration = math.sqrt(
        sum(row.weight / total_weight * (row.observed_rate - row.mean_probability) ** 2 for row in bucket_rows)
    )
    reliability = sum(row.weight / total_weight * (row.observed_rate - row.mean_probability) ** 2 for row in bucket_rows)
    resolution = sum(row.weight / total_weight * (row.observed_rate - base_rate) ** 2 for row in bucket_rows)
    uncertainty = base_rate * (1 - base_rate)

    decisive = p != 0.5
    binary_predictions = (p[decisive] > 0.5).astype(int)
    decisive_outcomes = y[decisive]
    decisive_weights = None if w is None else w[decisive]
    decisive_weight_sum = float(decisive_weights.sum()) if decisive_weights is not None else float(decisive.sum())
    both_classes = np.unique(y).size == 2
    auc = float(roc_auc_score(y, p, sample_weight=w)) if both_classes else None
    pr_auc = float(average_precision_score(y, p, sample_weight=w)) if both_classes else None
    balanced = (
        float(balanced_accuracy_score(decisive_outcomes, binary_predictions, sample_weight=decisive_weights))
        if np.unique(decisive_outcomes).size == 2 and decisive_weight_sum > 0
        else None
    )
    if decisive.any() and decisive_weight_sum > 0:
        matches = (binary_predictions == decisive_outcomes).astype(float)
        dir_acc = float(matches.mean()) if decisive_weights is None else float(np.average(matches, weights=decisive_weights))
    else:
        dir_acc = None
    dir_cov = float(decisive.mean()) if w is None else float(decisive_weight_sum / total_weight)

    logit_p = np.log(clipped / (1 - clipped))
    try:
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            glm = sm.GLM(
                y,
                sm.add_constant(logit_p, has_constant="add"),
                family=sm.families.Binomial(),
                freq_weights=w,
            ).fit()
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
            if w is None:
                bootstrap_brier[start:stop] = squared_errors[sample_indices].mean(axis=1)
            else:
                w_sample = w[sample_indices]
                w_sums = w_sample.sum(axis=1)
                weighted_se = (squared_errors[sample_indices] * w_sample).sum(axis=1)
                bootstrap_brier[start:stop] = np.where(w_sums > 0, weighted_se / np.where(w_sums > 0, w_sums, 1.0), np.nan)
        valid_boot = bootstrap_brier[np.isfinite(bootstrap_brier)]
        ci_low, ci_high = (
            np.quantile(valid_boot, [0.025, 0.975]).tolist() if valid_boot.size > 0 else (None, None)
        )
    else:
        ci_low = ci_high = None

    if settlement_times is not None:
        bss_expanding, expanding_cov = brier_skill_score_expanding(
            p, y, settlement_times, evaluation_times=evaluation_times, weights=w,
        )
    else:
        bss_expanding, expanding_cov = None, 0.0

    bss_climatology = brier_skill_score(p, y, reference_probability=base_rate, weights=w)
    sharpness_var = float(np.var(p)) if w is None else float(np.average((p - np.average(p, weights=w)) ** 2, weights=w))
    entropy_vals = -(clipped * np.log2(clipped) + (1 - clipped) * np.log2(1 - clipped))
    entropy = float(np.mean(entropy_vals)) if w is None else float(np.average(entropy_vals, weights=w))
    mape = float(np.abs(p - y).mean()) if w is None else float(np.average(np.abs(p - y), weights=w))

    bucket_dicts = [
        {
            "lower": row.lower, "upper": row.upper, "n": row.count, "weight": row.weight,
            "mean_probability": row.mean_probability, "observed_rate": row.observed_rate,
            "ci_low": row.ci_low, "ci_high": row.ci_high,
        }
        for row in bucket_rows
    ]
    return {
        "n": int(p.size),
        "effective_sample_size": n_eff,
        "weighting": active_weighting,
        "event_base_rate": base_rate,
        "brier_score": bs,
        "brier_skill_score_50": brier_skill_score(p, y, reference_probability=0.5, weights=w),
        "brier_skill_score_expanding": bss_expanding,
        "expanding_baseline_coverage": expanding_cov,
        "brier_skill_score_climatology": bss_climatology,
        "log_loss": log_loss(p, y, epsilon=1e-15, weights=w),
        "log_loss_epsilon": 1e-15,
        "ece": expected_calibration_error(p, y, bins=bins, binning=binning, bin_edges=bin_edges, weights=w),
        "ece_binning": binning,
        "ece_bins": len(bucket_rows) if binning == "custom" else bins,
        "ece_bucket_presets": list(BUCKET_PRESETS),
        "max_calibration_error": mce,
        "mean_signed_calibration_error": signed_error,
        "rmse_calibration": rmse_calibration,
        "mean_absolute_probability_error": mape,
        "directional_accuracy": dir_acc,
        "directional_coverage": dir_cov,
        "balanced_accuracy": balanced,
        "roc_auc": auc,
        "precision_recall_auc": pr_auc,
        "calibration_intercept": calibration_intercept,
        "calibration_slope": calibration_slope,
        "forecast_sharpness_std": math.sqrt(max(0.0, sharpness_var)),
        "forecast_entropy": entropy,
        "brier_decomposition_approx": {
            "reliability": reliability,
            "resolution": resolution,
            "uncertainty": uncertainty,
            "approx_brier": reliability - resolution + uncertainty,
            "approximation_error": float(bs - (reliability - resolution + uncertainty)),
        },
        "brier_ci_low": ci_low,
        "brier_ci_high": ci_high,
        "bootstrap_seed": seed,
        "bootstrap_samples": bootstrap_samples,
        "buckets": bucket_dicts,
    }


def evaluate_forecast_table(
    forecasts: pl.DataFrame,
    *,
    bins: int = 10,
    binning: str = "equal_width",
    bin_edges: Sequence[float] | None = None,
    weighting: str = "outcome",
    weight_column: str | None = None,
    seed: int = 42,
    bootstrap_samples: int = 2000,
) -> list[dict]:
    """Create one summary per estimator/horizon from eligible independent outcomes."""
    required = {"outcome_id", "horizon_minutes", "estimator", "eligibility_status", "affirmative_probability", "settlement_label"}
    if missing := sorted(required - set(forecasts.columns)):
        raise ValueError(f"Forecast table missing required fields: {missing}")
    active_weight_col = weight_column or ("pre_cutoff_volume" if weighting == "pre_cutoff_volume" else None)
    if active_weight_col is not None and active_weight_col not in forecasts.columns:
        raise ValueError(f"Forecast table missing weight column: {active_weight_col}")

    summaries = []
    for group in forecasts.partition_by(["horizon_minutes", "estimator"], as_dict=True).values():
        eligible = group.filter((pl.col("eligibility_status") == "eligible") & pl.col("settlement_label").is_not_null())
        if eligible["outcome_id"].n_unique() != eligible.height:
            raise ValueError("A calibration cohort must contain one observation per independent outcome")
        weights = eligible[active_weight_col].to_list() if active_weight_col is not None else None
        settlement_times = eligible["settlement_time"].to_list() if "settlement_time" in eligible.columns else None
        evaluation_times = eligible["cutoff"].to_list() if "cutoff" in eligible.columns else None
        stats = evaluate_binary_cohort(
            eligible["affirmative_probability"].to_list(),
            eligible["settlement_label"].to_list(),
            bins=bins,
            binning=binning,
            bin_edges=bin_edges,
            weights=weights,
            weighting=weighting,
            settlement_times=settlement_times,
            evaluation_times=evaluation_times,
            seed=seed,
            bootstrap_samples=bootstrap_samples,
        )
        summaries.append({
            "horizon_minutes": int(group[0, "horizon_minutes"]), "estimator": group[0, "estimator"],
            "anchor_type": group[0, "anchor_type"], "market_outcomes": stats["n"],
            "independent_event_count": None, "bootstrap_unit": "market_outcome; parent event clustering unavailable",
            "missing_observations": group.filter(pl.col("eligibility_status") == "missing").height,
            "stale_observations": group.filter(pl.col("eligibility_status") == "stale").height,
            **stats,
        })
    return sorted(summaries, key=lambda row: (row["horizon_minutes"], row["estimator"]))
