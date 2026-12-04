# Data dictionary

This dictionary separates publisher-documented fields from fields observed in a local revision. Exact physical types are recorded in `data/manifests/source-schema.json`.

## `hip4_fills`

| Field                             | Meaning                                            | Use                                                                                                    |
| --------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `timestamp`                       | `Datetime(us, UTC)` in the inspected sample        | Point-in-time ordering; source tie ordering is not provided                                            |
| `outcome_id`                      | UInt32 HIP-4 outcome identifier                    | Market key; parent question/event relationship remains unknown                                         |
| `outcome_side`                    | YES or NO outcome token                            | Verified against official side-0/side-1 token encoding in the sample                                   |
| `direction`                       | Trade or lifecycle operation                       | Keep executions separate from settlements and other operations                                         |
| `crossed`                         | Source's execution-side marker                     | Combine with direction filter to count each trade once                                                 |
| `price`                           | Decimal(20,10) outcome token execution/event price | Forecast input only on eligible Buy/Sell executions; payout evidence only on Settlement rows           |
| `size`                            | Decimal(20,10) execution/event quantity            | Used as a trailing quantity weight; not as quote-currency notional                                     |
| `trade_id`, `tx_hash`, `order_id` | Source identifiers                                 | `trade_id` is unique in the selected crossed Buy/Sell sample; ordering beyond timestamp is not assumed |
| `quote_symbol`                    | Source quote label                                 | Not reliable for historical settlement currency                                                        |

Other fields (including `coin`, address, fee, block ordering, or notional) are not assumed until present in a recorded schema. Raw source columns are retained in raw Parquet.

## `candles_1m`

| Field                          | Meaning                                                           |
| ------------------------------ | ----------------------------------------------------------------- |
| `minute`                       | UTC start of the candle interval                                  |
| `coin`                         | Market/token coin label                                           |
| `dex`                          | Venue; HIP-4 uses Hyperliquid                                     |
| `asset_class`                  | Filter to `outcome` for HIP-4                                     |
| `open`, `high`, `low`, `close` | Price observations within that minute                             |
| `volume`                       | Candle volume; require source currency semantics before weighting |

Candle rows exist only for minutes with trades. At cutoff `C`, a candle starting at `m` is eligible only when `m + 1 minute <= C` and it does not overlap the settlement boundary.

## Derived records

- `executions.parquet`: only crossed Buy/Sell source rows.
- `lifecycle_events.parquet`: source rows outside that exact filter.
- `settlement_evidence.parquet`: raw Settlement-direction rows, not yet necessarily canonical outcomes.
- `forecast_observations.parquet`: retrospective eligible price snapshots; this file alone does not assert a verified result label.
- `outcome_tokens.parquet`: side-token registry with the official encoding check against `coin`.
- `settlements.parquet`: one outcome-level audit record with status, paired payout evidence, transaction/timestamp checks, and a binary label only for verified source payout pairs.
