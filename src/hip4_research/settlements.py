from __future__ import annotations

import polars as pl


def reconstruct_settlements(rows: pl.DataFrame) -> pl.DataFrame:
    """Produce conservative outcome-level settlement decisions from raw payout rows.

    The source snapshot stores repeated holder payout rows. We do not count those as
    separate outcomes. A source-verified binary label requires one settlement
    transaction, aligned timestamps, both YES and NO token sides, one payout per
    side, and complementary exact 0/1 payouts. Everything else remains explicit.
    """
    required = {"outcome_id", "outcome_side", "timestamp", "price", "tx_hash", "trade_id", "direction"}
    missing = sorted(required - set(rows.columns))
    if missing:
        raise ValueError(f"Settlement data lacks required columns: {missing}")
    data = rows.filter(pl.col("direction") == "Settlement")
    if data.is_empty():
        return pl.DataFrame(schema={
            "outcome_id": pl.UInt32, "settlement_time": pl.Datetime("us", "UTC"),
            "settlement_label": pl.UInt8, "status": pl.String, "evidence": pl.String,
        })
    per_side = data.group_by("outcome_id", "outcome_side").agg(
        pl.len().alias("source_rows"),
        pl.col("trade_id").n_unique().alias("holder_trade_ids"),
        pl.col("price").n_unique().alias("payout_variants"),
        pl.col("price").min().alias("payout_min"),
        pl.col("price").max().alias("payout_max"),
        pl.col("timestamp").n_unique().alias("side_timestamp_count"),
        pl.col("timestamp").min().alias("side_first_timestamp"),
        pl.col("timestamp").max().alias("side_last_timestamp"),
        pl.col("tx_hash").n_unique().alias("side_transaction_count"),
        pl.col("tx_hash").drop_nulls().unique().alias("side_transactions"),
    )
    yes = per_side.filter(pl.col("outcome_side").str.to_uppercase() == "YES").drop("outcome_side")
    no = per_side.filter(pl.col("outcome_side").str.to_uppercase() == "NO").drop("outcome_side")
    joined = yes.join(no, on="outcome_id", how="full", suffix="_no", coalesce=True)
    # Choose the first source timestamp only for the prospective anchor field. The
    # aligned-time invariant below must pass before this record can supply a label.
    joined = joined.with_columns(
        pl.min_horizontal("side_first_timestamp", "side_first_timestamp_no").alias("settlement_time"),
        (pl.col("side_timestamp_count").fill_null(0) + pl.col("side_timestamp_count_no").fill_null(0)).alias("timestamp_count_sum"),
        (pl.col("side_transaction_count").fill_null(0) + pl.col("side_transaction_count_no").fill_null(0)).alias("transaction_count_sum"),
        (pl.col("source_rows").fill_null(0) + pl.col("source_rows_no").fill_null(0)).alias("source_row_count"),
    )
    both_sides = pl.col("payout_min").is_not_null() & pl.col("payout_min_no").is_not_null()
    one_tx = (pl.col("side_transaction_count") == 1) & (pl.col("side_transaction_count_no") == 1)
    same_transaction = pl.col("side_transactions").list.first() == pl.col("side_transactions_no").list.first()
    same_time = (pl.col("side_timestamp_count") == 1) & (pl.col("side_timestamp_count_no") == 1) & (pl.col("side_first_timestamp") == pl.col("side_first_timestamp_no"))
    single_payout = (pl.col("payout_variants") == 1) & (pl.col("payout_variants_no") == 1)
    binary_payout = ((pl.col("payout_min") == 0) | (pl.col("payout_min") == 1)) & ((pl.col("payout_min_no") == 0) | (pl.col("payout_min_no") == 1))
    complementary = (pl.col("payout_min") + pl.col("payout_min_no")) == 1
    verified = both_sides & one_tx & same_transaction & same_time & single_payout & binary_payout & complementary
    fractional = both_sides & one_tx & same_transaction & same_time & single_payout & complementary & ~binary_payout
    status = (
        pl.when(verified).then(pl.lit("verified_source_binary"))
        .when(fractional).then(pl.lit("fractional"))
        .when(both_sides & ~complementary).then(pl.lit("conflicting"))
        .when(~both_sides).then(pl.lit("insufficient_evidence"))
        .when(~one_tx | ~same_transaction | ~same_time | ~single_payout).then(pl.lit("conflicting"))
        .otherwise(pl.lit("unsupported_settlement_type"))
    )
    validations = pl.concat_str([
        pl.when(both_sides).then(pl.lit("both_sides_present")).otherwise(pl.lit("missing_complementary_side")),
        pl.when(one_tx).then(pl.lit("single_transaction_per_side")).otherwise(pl.lit("multiple_or_missing_transactions")),
        pl.when(same_transaction).then(pl.lit("shared_yes_no_transaction")).otherwise(pl.lit("different_yes_no_transactions")),
        pl.when(same_time).then(pl.lit("side_timestamps_aligned")).otherwise(pl.lit("side_timestamps_not_aligned")),
        pl.when(single_payout).then(pl.lit("single_payout_per_side")).otherwise(pl.lit("multiple_payout_values")),
        pl.when(complementary).then(pl.lit("payouts_complementary")).otherwise(pl.lit("payouts_not_complementary")),
    ], separator="; ")
    return joined.with_columns(
        status.alias("status"),
        pl.when(verified).then(pl.col("payout_min").cast(pl.UInt8)).otherwise(None).cast(pl.UInt8).alias("settlement_label"),
        validations.alias("validation_summary"),
        pl.lit("Hydromancer Reservoir HIP-4 Settlement event; paired YES/NO payout invariant").alias("evidence_source"),
    ).select(
        "outcome_id", "settlement_time", "settlement_label", "status", "source_row_count",
        "holder_trade_ids", "holder_trade_ids_no", "payout_min", "payout_min_no",
        "side_transaction_count", "side_transaction_count_no", "side_transactions",
        "side_transactions_no", "validation_summary", "evidence_source",
    ).sort("outcome_id")
