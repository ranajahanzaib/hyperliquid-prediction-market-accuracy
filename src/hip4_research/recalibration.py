from __future__ import annotations

import hashlib
import json
from collections import defaultdict
from datetime import UTC, datetime, time

import numpy as np
import polars as pl
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression

from hip4_research import METHODOLOGY_VERSION
from hip4_research.evaluation import evaluate_binary_cohort


def expanding_recalibration_runs(
    forecasts: pl.DataFrame,
    *,
    horizon_minutes: int = 60,
    estimator: str = "last_complement_normalized_execution",
    minimum_training_outcomes: int = 20,
    minimum_isotonic_outcomes: int = 50,
    seed: int = 42,
    bootstrap_samples: int = 2000,
    dataset_revision: str = "unknown",
) -> list[dict]:
    """Evaluate prequential calibrators using only labels known before each UTC day.

    Outcomes whose settlement time falls on a test day are unavailable to every
    model tested that day. This day-start embargo is conservative and prevents
    labels that settle later on the same day from entering training.
    """
    required = {
        "outcome_id", "settlement_time", "settlement_label", "cutoff",
        "horizon_minutes", "estimator", "affirmative_probability", "eligibility_status",
    }
    if missing := sorted(required - set(forecasts.columns)):
        raise ValueError(f"Forecast table missing required fields: {missing}")
    selected = forecasts.filter(
        (pl.col("horizon_minutes") == horizon_minutes)
        & (pl.col("estimator") == estimator)
        & (pl.col("eligibility_status") == "eligible")
        & pl.col("settlement_label").is_not_null()
        & pl.col("affirmative_probability").is_not_null()
    ).sort("cutoff")
    if selected["outcome_id"].n_unique() != selected.height:
        raise ValueError("A recalibration run requires one forecast per outcome, horizon, and estimator")

    by_test_day: dict[datetime, list[dict]] = defaultdict(list)
    for row in selected.iter_rows(named=True):
        cutoff = row["cutoff"]
        if cutoff.tzinfo is None:
            raise ValueError("Forecast cutoffs must be timezone-aware")
        day_start = datetime.combine(cutoff.astimezone(UTC).date(), time.min, tzinfo=UTC)
        by_test_day[day_start].append(row)

    predictions: dict[str, list[tuple[dict, float, int, int]]] = defaultdict(list)
    training_periods: list[datetime] = []
    test_cutoffs: list[datetime] = []
    for day_start, test_rows in sorted(by_test_day.items()):
        training = selected.filter(pl.col("settlement_time") < day_start)
        labels = training["settlement_label"].to_numpy().astype(int)
        if len(labels) < minimum_training_outcomes or np.unique(labels).size != 2:
            continue
        train_p = np.clip(training["affirmative_probability"].to_numpy(), 1e-6, 1 - 1e-6)
        train_x = np.log(train_p / (1 - train_p)).reshape(-1, 1)
        test_p = np.clip(np.asarray([row["affirmative_probability"] for row in test_rows], dtype=float), 1e-6, 1 - 1e-6)
        test_x = np.log(test_p / (1 - test_p)).reshape(-1, 1)
        test_y = np.asarray([row["settlement_label"] for row in test_rows], dtype=int)
        base_rate = float(labels.mean())

        models: dict[str, np.ndarray] = {
            "original": test_p,
            "expanding_base_rate": np.full(len(test_rows), base_rate),
        }
        logistic = LogisticRegression(random_state=seed, max_iter=1000)
        logistic.fit(train_x, labels)
        models["logistic"] = logistic.predict_proba(test_x)[:, 1]
        if len(labels) >= minimum_isotonic_outcomes:
            isotonic = IsotonicRegression(y_min=0, y_max=1, out_of_bounds="clip")
            isotonic.fit(train_p, labels)
            models["isotonic"] = isotonic.predict(test_p)

        training_periods.extend(training["settlement_time"].to_list())
        test_cutoffs.extend([row["cutoff"] for row in test_rows])
        for name, probabilities in models.items():
            predictions[name].extend(
                (row, float(probability), int(outcome), len(labels))
                for row, probability, outcome in zip(test_rows, probabilities, test_y, strict=True)
            )

    if not predictions:
        return []

    run_config = {
        "horizon_minutes": horizon_minutes,
        "estimator": estimator,
        "minimum_training_outcomes": minimum_training_outcomes,
        "minimum_isotonic_outcomes": minimum_isotonic_outcomes,
        "seed": seed,
        "bootstrap_samples": bootstrap_samples,
        "training_cutoff": "settlement_time strictly before UTC test-day start",
        "evaluation": "expanding-window walk-forward; test outcomes scored once",
    }
    run_identity = hashlib.sha256(json.dumps({
        "config": run_config,
        "dataset_revision": dataset_revision,
        "methodology_version": METHODOLOGY_VERSION,
    }, sort_keys=True).encode())
    for row in selected.iter_rows(named=True):
        identity_row = {
            "outcome_id": int(row["outcome_id"]),
            "cutoff": row["cutoff"].isoformat(),
            "settlement_time": row["settlement_time"].isoformat(),
            "settlement_label": int(row["settlement_label"]),
            "affirmative_probability": float(row["affirmative_probability"]),
        }
        run_identity.update(json.dumps(identity_row, sort_keys=True, separators=(",", ":")).encode())
        run_identity.update(b"\n")
    run_id = run_identity.hexdigest()[:16]
    run_created_at = datetime.now(UTC).isoformat()
    rows = []
    for model, scored in sorted(predictions.items()):
        probabilities = [item[1] for item in scored]
        outcomes = [item[2] for item in scored]
        reference_probabilities = [
            float(np.clip(item[0]["affirmative_probability"], 1e-15, 1 - 1e-15))
            for item in scored
        ]
        metrics = evaluate_binary_cohort(
            probabilities, outcomes, seed=seed, bootstrap_samples=bootstrap_samples,
        )
        reference_metrics = evaluate_binary_cohort(
            reference_probabilities, outcomes, seed=seed, bootstrap_samples=0,
        )
        model_train_sizes = [item[3] for item in scored]
        rows.append({
            "run_id": run_id,
            "run_created_at_utc": run_created_at,
            "model": model,
            "horizon_minutes": horizon_minutes,
            "estimator": estimator,
            "out_of_sample_outcomes": len(scored),
            "training_outcomes_min": min(model_train_sizes),
            "training_outcomes_median": float(np.median(model_train_sizes)),
            "training_outcomes_max": max(model_train_sizes),
            "comparison_cohort_outcomes": len(scored),
            "original_brier_score_same_cohort": reference_metrics["brier_score"],
            "brier_score_delta_vs_original": (
                metrics["brier_score"] - reference_metrics["brier_score"]
                if metrics["brier_score"] is not None and reference_metrics["brier_score"] is not None else None
            ),
            "original_log_loss_same_cohort": reference_metrics["log_loss"],
            "log_loss_delta_vs_original": (
                metrics["log_loss"] - reference_metrics["log_loss"]
                if metrics["log_loss"] is not None and reference_metrics["log_loss"] is not None else None
            ),
            "training_settlement_start_utc": min(training_periods).isoformat(),
            "training_settlement_end_utc": max(training_periods).isoformat(),
            "test_cutoff_start_utc": min(test_cutoffs).isoformat(),
            "test_cutoff_end_utc": max(test_cutoffs).isoformat(),
            "dataset_revision": dataset_revision,
            "methodology_version": METHODOLOGY_VERSION,
            "bootstrap_unit": "market_outcome; parent event clustering unavailable",
            "configuration": run_config,
            **metrics,
        })
    return rows
