# Leakage prevention

Settlement-relative results are retrospective. For settlement anchor `T` and requested horizon `H`, the permitted observation cutoff is `T − H`. Executions at or after settlement are ineligible; an execution exactly at the cutoff is allowed only if it is a canonical crossed Buy/Sell record. If exchange ordering cannot establish whether a same-timestamp observation preceded settlement, it is excluded.

Completed candle features require the full one-minute interval to end at or before the cutoff and before settlement. Forecast staleness is measured from cutoff to source timestamp and capped by the configured threshold. No future fill, settlement price, or later candle is interpolated backward. A verified binary label is assigned only when both token sides have aligned, complementary binary payout evidence.

The tests include post-settlement fills, exact timestamp collisions, cutoff candle boundaries, missing/stale observations and paired versus one-sided settlement evidence. Parent question identity is unavailable in the current source sample; outcome-level bootstrap intervals therefore do not claim event-cluster coverage.
