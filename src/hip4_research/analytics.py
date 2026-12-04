from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from itertools import pairwise

import numpy as np
from scipy.stats import norm


@dataclass(frozen=True)
class CalibrationBucket:
    lower: float
    upper: float
    count: int
    mean_probability: float
    observed_rate: float
    ci_low: float
    ci_high: float


def _arrays(probabilities: Sequence[float], outcomes: Sequence[int]) -> tuple[np.ndarray, np.ndarray]:
    p = np.asarray(probabilities, dtype=float)
    y = np.asarray(outcomes, dtype=float)
    if p.ndim != 1 or y.ndim != 1 or p.size != y.size:
        raise ValueError("probabilities and outcomes must be equally sized 1D arrays")
    if not np.all(np.isfinite(p)) or np.any((p < 0) | (p > 1)):
        raise ValueError("probabilities must be finite and in [0, 1]")
    if not np.all(np.isin(y, [0, 1])):
        raise ValueError("outcomes must contain only binary labels 0 or 1")
    return p, y


def brier_score(probabilities: Sequence[float], outcomes: Sequence[int]) -> float | None:
    p, y = _arrays(probabilities, outcomes)
    return float(np.mean(np.square(p - y))) if p.size else None


def brier_skill_score(probabilities: Sequence[float], outcomes: Sequence[int], reference_probability: float = 0.5) -> float | None:
    p, y = _arrays(probabilities, outcomes)
    if p.size == 0:
        return None
    if not 0 <= reference_probability <= 1:
        raise ValueError("reference_probability must be in [0, 1]")
    reference = float(np.mean(np.square(reference_probability - y)))
    return None if reference == 0 else 1 - float(np.mean(np.square(p - y))) / reference


def log_loss(probabilities: Sequence[float], outcomes: Sequence[int], epsilon: float = 1e-15) -> float | None:
    p, y = _arrays(probabilities, outcomes)
    if not 0 < epsilon < 0.5:
        raise ValueError("epsilon must be in (0, 0.5)")
    if p.size == 0:
        return None
    clipped = np.clip(p, epsilon, 1 - epsilon)
    return float(-np.mean(y * np.log(clipped) + (1 - y) * np.log1p(-clipped)))


def calibration_buckets(probabilities: Sequence[float], outcomes: Sequence[int], bins: int = 10, confidence: float = 0.95) -> list[CalibrationBucket]:
    p, y = _arrays(probabilities, outcomes)
    if bins < 1 or not 0 < confidence < 1:
        raise ValueError("bins must be positive and confidence in (0, 1)")
    edges = np.linspace(0, 1, bins + 1)
    alpha = 1 - confidence
    z = float(norm.ppf(1 - alpha / 2))
    result = []
    for index, (lower, upper) in enumerate(pairwise(edges)):
        mask = (p >= lower) & ((p < upper) if index < bins - 1 else (p <= upper))
        count = int(mask.sum())
        if not count:
            continue
        successes = int(y[mask].sum())
        observed = successes / count
        z_squared = z * z
        denominator = 1 + z_squared / count
        center = (observed + z_squared / (2 * count)) / denominator
        margin = z * np.sqrt(observed * (1 - observed) / count + z_squared / (4 * count * count)) / denominator
        lo = max(0.0, float(center - margin))
        hi = min(1.0, float(center + margin))
        result.append(CalibrationBucket(float(lower), float(upper), count, float(p[mask].mean()), successes / count, lo, hi))
    return result


def expected_calibration_error(probabilities: Sequence[float], outcomes: Sequence[int], bins: int = 10) -> float | None:
    p, y = _arrays(probabilities, outcomes)
    if p.size == 0:
        return None
    return float(sum(b.count / p.size * abs(b.mean_probability - b.observed_rate) for b in calibration_buckets(p, y, bins)))

