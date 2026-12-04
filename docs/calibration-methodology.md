# Calibration methodology

Methodology version: `0.2.0`.

## Estimand

For source-verified binary settlements, compare the mean forecast probability in a prespecified bucket with the fraction of outcome-level labels marked YES. An observation is one canonical outcome at one horizon and estimator. Complementary YES/NO tokens are normalized to one affirmative probability and never counted as separate outcomes. Parent question/event identifiers are unavailable, so independent-event clustering cannot be claimed; the current intervals resample or count market outcomes and are preliminary.

## Metrics

- Brier score: mean `(p - y)^2`; smaller is better.
- Brier skill score: `1 - BS_model / BS_reference`; reference probability and its information timing must be stated. It is undefined when reference loss is zero.
- Log loss: mean Bernoulli negative log likelihood. Exact 0/1 probabilities are clipped at epsilon `1e-15`; the clipping choice is explicit.
- Expected calibration error: weighted absolute gap between mean forecast and observed event rate, with fixed-width `[0,1]` bins by default. Empty bins are omitted.
- Reliability intervals: two-sided 95% Wilson score intervals per populated probability bin.
- Brier intervals: outcome-level bootstrap in Python summaries; the interactive overview uses a normal approximation and suppresses the interval for fewer than 30 outcomes. Neither interval accounts for unobserved parent-event clustering.

## Interactive calibration explorer

The Calibration Explorer requests the selected horizon and estimator from `/api/v1/calibration/observations`, then includes only eligible forecasts with verified binary labels. It supports equal-width bins and an equal-frequency rank assignment that keeps identical forecast probabilities together; tied values can therefore produce uneven or empty bins. Users can change the bucket count, Wilson confidence level, and minimum bucket size shown in the chart. Buckets hidden by the display minimum remain in the data table and in the overall scores.

The chart modes are alternate displays of the same bucket aggregates: reliability, bucket scatter, sample-weighted bubbles, expected-versus-observed bars, signed residuals, and confidence reliability. The bubble radius is proportional to the square root of the bucket count, so bubble area is proportional to count. The probability histogram always uses equal-width bins on the shared 0–1 scale. Brier score and ECE are recomputed from the selected eligible outcomes and active bins; mean signed error is computed over outcomes. A bucket inspection lists its underlying outcome IDs, source-level forecast fields, mean Brier loss, and Wilson interval, and can export those rows to CSV.

The interactive chart is withheld when more than 10,000 rows are returned for one horizon and estimator, avoiding a partial-cohort estimate. Horizon and estimator comparison curves use each selected cohort independently; they are not restricted to a common set of outcomes. Parent-event identities and independent event counts remain unavailable, so these comparisons are descriptive and outcome-weighted.

## Cohort and leakage

The current extraction is retrospective relative to the first paired settlement row, not a real-time strategy. At anchor `T` and horizon `H`, cutoff is `T-H`; only executions at or before cutoff and strictly before settlement are eligible. Freshness is independently bounded. Missing observations are excluded rather than forward-filled without limit.

Every metric publishes dataset revision, methodology version, estimator, horizon, anchor, market-outcome cohort size, missing/stale counts, and a warning that independent-event counts are unavailable. The full dated source snapshot contains 25,472 source-verified outcomes; the May 2026 subset contains 102. Results are descriptive of this source snapshot and should not be interpreted as implementable forecasts or generalized beyond its observed markets and period.

## Experimental recalibration

`hip4-research recalibrate` evaluates original forecasts, a historical expanding base rate, logistic recalibration, and isotonic regression on a prequential test cohort. Forecasts are grouped by UTC cutoff day. Each test-day model is trained only on labels whose settlement timestamp is strictly earlier than that day's start, so same-day settlements are embargoed even when they occurred before an individual forecast cutoff. Isotonic regression is omitted until its configured minimum training size is available. Metrics are calculated only over rows for which a model produced an out-of-sample prediction. Every model row also includes the original Brier score and log loss on that exact same test cohort, plus score differences, so models with different coverage are not treated as a direct comparison on one shared test set. Training counts, date ranges, revision, configuration, and outcome-level bootstrap uncertainty are retained with each run. Parent-event clustering remains unavailable, and a small or single-class historical training set can leave some or all models unevaluated.
