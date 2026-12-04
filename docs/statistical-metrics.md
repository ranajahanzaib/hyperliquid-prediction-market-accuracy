# Statistical metrics

For probabilities `pᵢ` and audited binary labels `yᵢ`, Brier score is `mean((pᵢ−yᵢ)²)` and lower values are better. The current reference is an explicit constant 50% probability; Brier skill is undefined if its reference score is zero. Log loss clips probabilities only at the documented numerical epsilon. ECE uses ten equal-width bins and the count-weighted absolute difference between bin mean probability and observed rate.

Reliability coordinates use each populated bin's actual mean prediction. Empty bins are omitted. Wilson intervals summarize binomial proportions under an independence assumption; here the independent unit is not established because parent event IDs are absent. Bootstrap resampling is deterministic and samples verified outcomes, so its intervals are outcome-level and should not be read as event-clustered uncertainty. Binned Brier decomposition is approximate, not an exact observation-level identity.

Classification at 50% is distinct from calibration. Exactly 50% is treated as a tie and omitted from directional and balanced accuracy; directional coverage reports the fraction of observations with a non-tied prediction. Undefined metrics are serialized as null.
