from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from itertools import pairwise

import numpy as np
from scipy.stats import norm

BUCKET_PRESETS = (5, 10, 20, 50)
BINNING_METHODS = ("equal_width", "quantile", "custom")


@dataclass(frozen=True)
class CalibrationBucket:
    lower: float
    upper: float
    count: int
    mean_probability: float
    observed_rate: float
    ci_low: float
    ci_high: float
    weight: float = 0.0


def _arrays(
    probabilities: Sequence[float],
    outcomes: Sequence[int],
    weights: Sequence[float] | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray | None]:
    p = np.asarray(probabilities, dtype=float)
    y = np.asarray(outcomes, dtype=float)
    if p.ndim != 1 or y.ndim != 1 or p.size != y.size:
        raise ValueError("probabilities and outcomes must be equally sized 1D arrays")
    if not np.all(np.isfinite(p)) or np.any((p < 0) | (p > 1)):
        raise ValueError("probabilities must be finite and in [0, 1]")
    if not np.all(np.isin(y, [0, 1])):
        raise ValueError("outcomes must contain only binary labels 0 or 1")
    if weights is None:
        return p, y, None
    w = np.asarray(weights, dtype=float)
    if w.ndim != 1 or w.size != p.size:
        raise ValueError("weights must be a 1D array matching probabilities")
    if not np.all(np.isfinite(w)) or np.any(w < 0):
        raise ValueError("weights must be finite and non-negative")
    if p.size > 0 and float(np.sum(w)) <= 0:
        raise ValueError("weights must have positive total sum")
    return p, y, w


def _weighted_mean(values: np.ndarray, weights: np.ndarray | None) -> float:
    if weights is None:
        return float(np.mean(values))
    return float(np.average(values, weights=weights))


def brier_score(
    probabilities: Sequence[float],
    outcomes: Sequence[int],
    *,
    weights: Sequence[float] | None = None,
) -> float | None:
    p, y, w = _arrays(probabilities, outcomes, weights)
    return _weighted_mean(np.square(p - y), w) if p.size else None


def brier_skill_score(
    probabilities: Sequence[float],
    outcomes: Sequence[int],
    reference_probability: float = 0.5,
    *,
    weights: Sequence[float] | None = None,
) -> float | None:
    p, y, w = _arrays(probabilities, outcomes, weights)
    if p.size == 0:
        return None
    if not 0 <= reference_probability <= 1:
        raise ValueError("reference_probability must be in [0, 1]")
    reference = _weighted_mean(np.square(reference_probability - y), w)
    return None if reference == 0 else 1 - _weighted_mean(np.square(p - y), w) / reference


def expanding_base_rate_baselines(
    outcomes: Sequence[int],
    settlement_times: Sequence[object],
    evaluation_times: Sequence[object] | None = None,
) -> tuple[np.ndarray, float]:
    """Compute strictly backward-looking expanding base-rate baselines without look-ahead."""
    y = np.asarray(outcomes, dtype=float)
    if y.ndim != 1 or not np.all(np.isin(y, [0, 1])):
        raise ValueError("outcomes must be a 1D binary array")
    n = y.size
    if len(settlement_times) != n:
        raise ValueError("settlement_times must match outcomes length")
    eval_times = settlement_times if evaluation_times is None else evaluation_times
    if len(eval_times) != n:
        raise ValueError("evaluation_times must match outcomes length")
    if n == 0:
        return np.empty(0, dtype=float), 0.0

    settle_arr = np.asarray(settlement_times)
    eval_arr = np.asarray(eval_times)
    order = np.argsort(settle_arr, kind="mergesort")
    sorted_settle = settle_arr[order]
    sorted_y = y[order]
    prefix_sum = np.concatenate(([0.0], np.cumsum(sorted_y)))
    prior_counts = np.searchsorted(sorted_settle, eval_arr, side="left")

    baselines = np.full(n, np.nan, dtype=float)
    has_prior = prior_counts > 0
    baselines[has_prior] = prefix_sum[prior_counts[has_prior]] / prior_counts[has_prior]
    return baselines, float(np.mean(has_prior))


def brier_skill_score_expanding(
    probabilities: Sequence[float],
    outcomes: Sequence[int],
    settlement_times: Sequence[object],
    *,
    evaluation_times: Sequence[object] | None = None,
    weights: Sequence[float] | None = None,
) -> tuple[float | None, float]:
    """Brier skill score against an expanding historical base-rate baseline."""
    p, y, w = _arrays(probabilities, outcomes, weights)
    if p.size == 0:
        return None, 0.0
    baselines, coverage = expanding_base_rate_baselines(y, settlement_times, evaluation_times)
    valid = np.isfinite(baselines)
    if not np.any(valid):
        return None, 0.0
    w_valid = None if w is None else w[valid]
    if w_valid is not None and float(np.sum(w_valid)) <= 0:
        return None, coverage
    ref_brier = _weighted_mean(np.square(baselines[valid] - y[valid]), w_valid)
    if ref_brier == 0:
        return None, coverage
    model_brier = _weighted_mean(np.square(p[valid] - y[valid]), w_valid)
    return 1.0 - model_brier / ref_brier, coverage


def log_loss(
    probabilities: Sequence[float],
    outcomes: Sequence[int],
    epsilon: float = 1e-15,
    *,
    weights: Sequence[float] | None = None,
) -> float | None:
    p, y, w = _arrays(probabilities, outcomes, weights)
    if not 0 < epsilon < 0.5:
        raise ValueError("epsilon must be in (0, 0.5)")
    if p.size == 0:
        return None
    clipped = np.clip(p, epsilon, 1 - epsilon)
    return _weighted_mean(-(y * np.log(clipped) + (1 - y) * np.log1p(-clipped)), w)


def resolve_bin_edges(
    probabilities: Sequence[float],
    *,
    bins: int = 10,
    binning: str = "equal_width",
    bin_edges: Sequence[float] | None = None,
) -> np.ndarray:
    """Resolve monotonically increasing probability bin edges covering [0, 1]."""
    if binning not in BINNING_METHODS:
        raise ValueError(f"binning must be one of {BINNING_METHODS}")
    if binning == "custom":
        if bin_edges is None:
            raise ValueError("bin_edges must be provided when binning='custom'")
        edges = np.asarray(bin_edges, dtype=float)
        if edges.ndim != 1 or edges.size < 2 or not np.all(np.isfinite(edges)):
            raise ValueError("bin_edges must be a finite 1D sequence with at least 2 boundaries")
        if not np.all(np.diff(edges) > 0):
            raise ValueError("bin_edges must be strictly increasing")
        if edges[0] != 0.0 or edges[-1] != 1.0:
            raise ValueError("bin_edges must start at 0.0 and end at 1.0 so 1.0 belongs to the final bucket")
        return edges

    if bins < 1:
        raise ValueError("bins must be positive")
    if binning == "equal_width":
        return np.linspace(0.0, 1.0, bins + 1)

    p = np.asarray(probabilities, dtype=float)
    if p.size == 0 or bins == 1:
        return np.linspace(0.0, 1.0, bins + 1)
    interior = np.unique(np.quantile(p, np.linspace(0.0, 1.0, bins + 1)[1:-1]))
    interior = interior[(interior > 0.0) & (interior < 1.0)]
    return np.concatenate(([0.0], interior, [1.0]))


def calibration_buckets(
    probabilities: Sequence[float],
    outcomes: Sequence[int],
    bins: int = 10,
    confidence: float = 0.95,
    *,
    binning: str = "equal_width",
    bin_edges: Sequence[float] | None = None,
    weights: Sequence[float] | None = None,
) -> list[CalibrationBucket]:
    p, y, w = _arrays(probabilities, outcomes, weights)
    if not 0 < confidence < 1:
        raise ValueError("confidence must be in (0, 1)")
    edges = resolve_bin_edges(p, bins=bins, binning=binning, bin_edges=bin_edges)
    num_bins = edges.size - 1
    alpha = 1 - confidence
    z = float(norm.ppf(1 - alpha / 2))
    z_squared = z * z
    result = []
    for index, (lower, upper) in enumerate(pairwise(edges)):
        mask = (p >= lower) & ((p < upper) if index < num_bins - 1 else (p <= upper))
        count = int(mask.sum())
        if not count:
            continue
        if w is None:
            weight_sum = float(count)
            n_eff = float(count)
            mean_prob = float(p[mask].mean())
            observed = float(y[mask].sum()) / count
        else:
            w_bucket = w[mask]
            weight_sum = float(w_bucket.sum())
            if weight_sum <= 0:
                continue
            n_eff = (weight_sum * weight_sum) / float(np.sum(w_bucket * w_bucket))
            mean_prob = float(np.average(p[mask], weights=w_bucket))
            observed = float(np.average(y[mask], weights=w_bucket))

        denominator = 1 + z_squared / n_eff
        center = (observed + z_squared / (2 * n_eff)) / denominator
        margin = z * np.sqrt(observed * (1 - observed) / n_eff + z_squared / (4 * n_eff * n_eff)) / denominator
        lo = max(0.0, float(center - margin))
        hi = min(1.0, float(center + margin))
        result.append(CalibrationBucket(float(lower), float(upper), count, mean_prob, observed, lo, hi, weight_sum))
    return result


def expected_calibration_error(
    probabilities: Sequence[float],
    outcomes: Sequence[int],
    bins: int = 10,
    *,
    binning: str = "equal_width",
    bin_edges: Sequence[float] | None = None,
    weights: Sequence[float] | None = None,
) -> float | None:
    p, y, w = _arrays(probabilities, outcomes, weights)
    if p.size == 0:
        return None
    buckets = calibration_buckets(p, y, bins=bins, binning=binning, bin_edges=bin_edges, weights=w)
    total_weight = float(p.size) if w is None else float(np.sum(w))
    return float(sum(b.weight / total_weight * abs(b.mean_probability - b.observed_rate) for b in buckets))

