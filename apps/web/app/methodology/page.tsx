import Link from "next/link";
import "../research.css";

export default function Methodology() {
  return (
    <main className="methodology">
      <Link href="/">← Research overview</Link>
      <div className="eyebrow">RESEARCH DESIGN / VERSION 0.2.0</div>
      <h1>Methodology &amp; evidence</h1>
      <p className="lead">
        Market prices are interpreted as implied probability estimates. They are
        not guaranteed to represent true probabilities.
      </p>
      <section>
        <h2>Source and identity</h2>
        <p>
          The current reproducible snapshot uses Hydromancer Reservoir at
          revision <code>6b40203b4363771c26d4b1ecfda7dca92263e3d4</code>.
          Canonical executions require <code>crossed=true</code> and direction{" "}
          <code>Buy</code> or <code>Sell</code>. Other directions remain
          lifecycle evidence and do not enter forecasts. HIP-4 candles are
          filtered by <code>asset_class=outcome</code>.
        </p>
        <p>
          Affirmative and complementary token IDs are checked against
          Hyperliquid&apos;s documented outcome asset encoding. A
          complementary-side execution is converted with <code>1 − price</code>.
          We count each outcome once per estimator and horizon.
        </p>
      </section>
      <section>
        <h2>Settlement labels</h2>
        <p>
          A binary label requires both outcome token sides to have aligned
          settlement evidence in the same transaction, with exact complementary
          payouts of zero and one. This is a source-payout verification, not an
          independent cross-check against official event metadata. One-sided or
          conflicting records are excluded and retained in the audit table.
        </p>
      </section>
      <section>
        <h2>Point-in-time forecasts</h2>
        <p>
          For retrospective settlement anchor <code>T</code> and horizon{" "}
          <code>H</code>, the cutoff is <code>T − H</code>. Only observations
          available at or before that cutoff and strictly before the settlement
          boundary qualify. Equal-time trades are excluded when source ordering
          cannot distinguish them. Candle features require the entire one-minute
          candle to have completed before cutoff.
        </p>
        <p>
          Last execution, complement-normalized execution, trailing VWAP,
          trailing median and completed affirmative candle close are kept as
          separate estimators. Staleness is measured and capped. Missing
          horizons remain missing.
        </p>
      </section>
      <section>
        <h2>Metrics and uncertainty</h2>
        <p>
          Brier score is the average squared probability error. ECE is the
          count-weighted absolute gap between mean predicted probability and
          observed rate in ten equal-width bins. Wilson intervals are shown for
          binomial rates. Outcome-level bootstrap intervals do not account for
          related outcomes because parent event identifiers are unavailable;
          outcomes must not be described as independent events.
        </p>
        <p>
          High classification accuracy does not necessarily indicate good
          calibration. Retrospective settlement-relative forecasts are not
          automatically equivalent to deployable real-time strategies.
        </p>
      </section>
      <section>
        <h2>Experimental recalibration</h2>
        <p>
          The recalibration route compares original probabilities with an
          expanding historical base rate, logistic recalibration, and isotonic
          regression. Models are refit by UTC test day using only labels settled
          before that day begins; same-day settlements are held out. This is a
          walk-forward research experiment, not a trading signal. Its current
          sample is small and has no parent-event identifiers, so model
          differences are exploratory.
        </p>
      </section>
      <section>
        <h2>Current coverage and limits</h2>
        <p>
          The committed sample window is May 2026. The verified source pair
          count and exact execution/candle coverage are displayed in the
          overview and data-quality routes. Only two labels have a 24-hour
          forecast in this sample, one has a three-day forecast, and longer
          horizons have none under the configured staleness cap. Category
          analysis, independent event-clustered uncertainty and scheduled-expiry
          analysis require metadata that is not present in the acquired source.
        </p>
        <p>
          <a
            href="https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir"
            target="_blank"
            rel="noreferrer"
          >
            Dataset source ↗
          </a>{" "}
          ·{" "}
          <a
            href="https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids"
            target="_blank"
            rel="noreferrer"
          >
            Official asset encoding ↗
          </a>
        </p>
      </section>
    </main>
  );
}
