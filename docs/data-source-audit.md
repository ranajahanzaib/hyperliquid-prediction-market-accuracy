# Data source audit

## Primary source

Source: [Hydromancer/hyperliquid-reservoir](https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir), accessed 2026-12-04. The repository is a dated public snapshot of Reservoir. The publisher describes HIP-4 fills from 2026-05-02 through 2026-11-17, covering 26,483 markets and 27,882,572 rows, and a daily one-minute candle table covering multiple asset classes. HIP-4 candle rows must be filtered to `asset_class = 'outcome'`.

The repository includes seven monthly HIP-4 Parquet files (May through November 2026) and 365 daily candle Parquet files (November 18, 2025 through November 17, 2026). At the inspected revision their combined published size is about 3.08 GB. The ingestion pipeline can acquire the full dated range or a date-limited subset.

## Full dated source run

The complete inventory was downloaded at revision `6b40203b4363771c26d4b1ecfda7dca92263e3d4`. Parquet metadata inspection found 27,882,572 fill rows and 112,733,388 all-asset candle rows. The source files use UTC microsecond timestamps, decimal prices and sizes, UInt32 outcome IDs, string outcome sides and directions, and Boolean `crossed` flags. No schema drift was observed across the seven fill files.

Across the full source, the canonical `crossed = true AND direction IN ('Buy', 'Sell')` filter yields 12,049,900 executions; 15,832,672 rows are lifecycle or non-canonical events. The canonical `trade_id` and derived internal trade IDs are unique. Observed lifecycle directions include Buy, Sell, Settlement, Split Outcome, Merge Outcome, Negate Outcome, and Merge Question. Filtering candles to `asset_class = 'outcome'` yields 4,660,796 candles across 49,918 token coins. All observed token encodings match the documented `10 × outcome_id + side` rule.

Settlement reconstruction found 25,472 source-verified binary payout pairs, 553 insufficient-evidence outcomes, and 13 fractional payout outcomes. The paired payout rule was applied across the complete acquired source. This remains source-level verification: no independent historical metadata cross-check or parent-event mapping is available.

## Observed sample

Sample: `hip4_fills_2026-05.parquet`, repository revision `6b40203b4363771c26d4b1ecfda7dca92263e3d4`, 2,621,478 rows from 2026-05-02 08:00:12.601 UTC to 2026-05-31 23:59:45.967 UTC. The local Parquet schema reports `timestamp` as timezone-aware UTC microseconds; `outcome_id` is UInt32; price/size are decimal(20,10); `outcome_side`, `direction`, and `coin` are strings; `crossed` is Boolean.

The canonical execution filter yields 1,176,087 crossed Buy/Sell rows, all with valid `[0,1]` prices. The remaining 1,445,391 rows are kept as lifecycle/non-canonical events. Observed directions are Buy, Sell, Settlement, Split Outcome, Merge Outcome, and Negate Outcome; Merge Question was absent in this month. Within crossed Buy/Sell records, `trade_id` is unique. Currency/notional fields are not used for dollar-volume measures.

The daily candle files contain all asset classes. Filtering `asset_class = 'outcome'` yields 141,238 outcome candles over 220 token coins. The minute timestamp is UTC microseconds and denotes the candle start. Only full candles ending no later than the forecast cutoff are eligible.

The May sample has Settlement rows for 126 outcome IDs. For 102, both YES and NO sides have one exact binary payout value each, both sides share one transaction hash and timestamp, and the payouts are complementary. Repeated holder rows are retained in raw evidence and summarized into one outcome-level record. Those 102 receive status `verified_source_binary`; 24 one-sided outcomes remain `insufficient_evidence`. This is source payout verification, not an independent metadata cross-check; parent-event cluster IDs are unavailable.

The official asset mapping `encoding = 10 × outcome_id + side`, with side 0 YES and side 1 NO, was checked against observed `coin` values (`#<encoding>`). There were zero encoding mismatches in the May source rows. The metadata registry still does not contain verified question names or parent-event IDs.

## Verified source semantics

- HIP-4 `direction` includes `Buy`, `Sell`, `Settlement`, `Split Outcome`, `Merge Outcome`, `Negate Outcome`, and `Merge Question`.
- Trade rows appear once per account. To represent one execution, select `crossed = true AND direction IN ('Buy', 'Sell')`.
- Filtering by `crossed` alone includes lifecycle operations and materially overcounts traded volume.
- `outcome_side` is documented as `YES` or `NO`; each market has two complementary coins.
- HIP-4 prices are in `[0, 1]` and can be read as side probabilities. A verified NO-side price can be transformed to YES probability as `1 - price`.
- `quote_symbol` remains `USDH` even after the underlying quote currency transition to USDC. It is not suitable for historical currency attribution.
- `candles_1m.minute` denotes the beginning of a minute. Only candles whose full minute ends no later than a forecast cutoff are eligible.
- Candle minutes without trades are absent; gaps must remain gaps rather than being imputed as fresh observations.
- Settlement events may repeat across holders. Raw row counts do not equal market-level settlement counts.

## Unverified items / open audit work

- Whether `outcome_id` values share parent questions/event identities; those relationships are not in the acquired source.
- Historical metadata, scheduled expiry, result-publication time, and category coverage.
- Whether transaction hashes, account-side source records, and repeated holder payout rows have the same uniqueness semantics across other revisions of the source.
- Quote currency and notional semantics by date.

Only source payout pairs that pass recorded binary, complement, timestamp, and transaction rules are promoted. They are labeled source-verified; the sample has no independent metadata cross-check or event-cluster mapping. A final trade price is never settlement evidence.

## License and provenance

Hydromancer states the dataset is CC BY 4.0. Credit “Hydromancer. Reservoir: Hyperliquid historical market data” and link to Hydromancer and Reservoir docs. Each downloaded source file is checksummed and captured with the Hugging Face repository revision in `data/manifests/`.
