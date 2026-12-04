from datetime import UTC, datetime

import polars as pl

from hip4_research.settlements import reconstruct_settlements

T = datetime(2026, 5, 10, 12, 0, tzinfo=UTC)


def payout_rows(*, yes=1.0, no=0.0, both=True, yes_time=T, no_time=T, tx_yes="tx-1", tx_no="tx-1"):
    rows = [
        {"outcome_id": 7, "outcome_side": "YES", "timestamp": yes_time, "price": yes, "tx_hash": tx_yes, "trade_id": 1, "direction": "Settlement"},
        {"outcome_id": 7, "outcome_side": "YES", "timestamp": yes_time, "price": yes, "tx_hash": tx_yes, "trade_id": 2, "direction": "Settlement"},
    ]
    if both:
        rows.extend([
            {"outcome_id": 7, "outcome_side": "NO", "timestamp": no_time, "price": no, "tx_hash": tx_no, "trade_id": 3, "direction": "Settlement"},
            {"outcome_id": 7, "outcome_side": "NO", "timestamp": no_time, "price": no, "tx_hash": tx_no, "trade_id": 4, "direction": "Settlement"},
        ])
    return pl.DataFrame(rows)


def test_repeated_holder_rows_consolidate_to_one_verified_outcome():
    result = reconstruct_settlements(payout_rows())
    assert result.height == 1
    assert result[0, "status"] == "verified_source_binary"
    assert result[0, "settlement_label"] == 1
    assert result[0, "source_row_count"] == 4


def test_single_sided_settlement_is_not_promoted():
    result = reconstruct_settlements(payout_rows(both=False))
    assert result[0, "status"] == "insufficient_evidence"
    assert result[0, "settlement_label"] is None


def test_conflicting_noncomplementary_payouts_are_retained():
    result = reconstruct_settlements(payout_rows(yes=1.0, no=1.0))
    assert result[0, "status"] == "conflicting"
    assert result[0, "settlement_label"] is None


def test_fractional_complementary_payouts_are_separate_from_binary_labels():
    result = reconstruct_settlements(payout_rows(yes=0.6, no=0.4))
    assert result[0, "status"] == "fractional"
    assert result[0, "settlement_label"] is None


def test_misaligned_or_multiple_transactions_remain_conflicting():
    time = datetime(2026, 5, 10, 12, 0, 1, tzinfo=UTC)
    result = reconstruct_settlements(payout_rows(no_time=time))
    assert result[0, "status"] == "conflicting"
    result = reconstruct_settlements(payout_rows(tx_no="tx-2"))
    assert result[0, "status"] == "conflicting"
