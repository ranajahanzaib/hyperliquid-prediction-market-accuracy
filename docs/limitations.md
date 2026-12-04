# Limitations

- The full dated source at revision `6b40203b4363771c26d4b1ecfda7dca92263e3d4` contains 25,472 source-verified paired binary payouts, 553 insufficient-evidence outcomes, and 13 fractional outcomes. The earlier May sample subset contains 102 verified pairs and 24 one-sided outcomes.
- Paired payout verification has not been checked against an independent historical metadata source or replicated across every monthly file.
- Outcome-to-question/event mappings, scheduled expiries, categories, and historical metadata availability are not yet established.
- The source's quote symbol does not track the actual historical quote currency transition.
- Minute candles omit inactive minutes and represent interval starts, not instant observations.
- Settlement-relative forecasts are retrospective; result publication and settlement completion may differ.
- The verified analysis covers the complete dated inventory at the pinned source revision, from May 2026 through November 2026 for fills and November 2025 through November 2026 for candles. It does not establish coverage beyond that published snapshot or other source revisions.
- Parent-event/question identifiers are unavailable. Outcome-level estimates and intervals may overstate effective sample size where outcomes share an event.
- ECE depends on bin edges. Binned reliability intervals and counts use the market-outcome cohort and do not account for unknown sibling dependence.
- The recalibration lab uses an experimental daily expanding-window walk-forward comparison and a conservative UTC day-start label embargo. Its test cohort can be small; parent-event grouping and a longer independent history are unavailable, so the results are exploratory rather than evidence of generalizable model improvement.
- No bid/ask data is included in the current acquisition path; trade-price estimators are not order-book midpoints or frictionless probabilities.
