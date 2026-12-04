# Settlement reconstruction

Settlement verification is the gate for all calibration claims. Raw `Settlement` records are preserved in `settlement_evidence.parquet`; repeated holder-level records are not counted as separate markets. A source payout pair is accepted only when both YES and NO sides have one binary payout each, share one settlement transaction and timestamp, and sum to exactly one. The YES payout is the outcome-level label. Across the acquired dated source, 25,472 outcomes meet these rules. Labels are source-verified and have not been cross-checked against independent metadata.

## Required audit before promotion

For each outcome, compare source settlement rows across both token sides, payout values, timestamps, and transaction identifiers. The full dated run retains repeated holder-level rows and their source counts, groups evidence by outcome, and applies the paired-payout invariant before label promotion. Store every validation result. Where rows conflict, retain the conflict.

A canonical status distinguishes source-verified binary, fractional, explicitly void/cancelled (when identified), unresolved, conflicting, insufficient evidence, and unsupported settlement semantics. Only source-verified binary labels enter ordinary Brier or calibration analyses. Across the full dated source snapshot, 25,472 outcomes pass the paired-payout invariant, 553 remain insufficient-evidence, and 13 have fractional payouts. The May-only subset contains 102 verified pairs and 24 one-sided outcomes.

The dataset's settlement timestamp is not treated as scheduled expiry, result-publication time, or final completion time. The forecast pipeline uses a retrospective first-paired-settlement boundary only and excludes trades at or after settlement because source ordering does not distinguish ties. The cohort is not an operationally available prediction strategy.

## Promotion criteria

Record evidence source, revision, passed and failed rules, conflicting rows, and exclusion reasons for every promoted settlement. Independent historical metadata would strengthen the source-level verification and is still missing.
