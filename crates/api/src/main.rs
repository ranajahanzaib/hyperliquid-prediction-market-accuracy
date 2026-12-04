use axum::{
    Json, Router,
    body::Body,
    extract::{Path, Query, State},
    http::{HeaderValue, Method, Request, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    env, fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{sync::Semaphore, task, time::timeout};

const METHODOLOGY_VERSION: &str = "0.2.0";

#[derive(Clone)]
struct AppState {
    warehouse: Option<PathBuf>,
    dataset_revision: String,
    queries: Arc<Semaphore>,
}

#[derive(Serialize)]
struct ApiMeta {
    api_version: &'static str,
    methodology_version: &'static str,
    dataset_revision: String,
    generated_at_utc: String,
    ready: bool,
    warning: Option<&'static str>,
}

#[derive(Deserialize)]
struct PageQuery {
    limit: Option<u32>,
    offset: Option<u32>,
    format: Option<String>,
    horizon_minutes: Option<u32>,
    estimator: Option<String>,
    cohort: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ExportFormat {
    Json,
    Csv,
    Parquet,
}

impl ExportFormat {
    fn parse(value: Option<&str>) -> Result<Self, ()> {
        match value.unwrap_or("json").to_ascii_lowercase().as_str() {
            "json" => Ok(Self::Json),
            "csv" => Ok(Self::Csv),
            "parquet" => Ok(Self::Parquet),
            _ => Err(()),
        }
    }

    fn extension(self) -> &'static str {
        match self {
            Self::Json => "json",
            Self::Csv => "csv",
            Self::Parquet => "parquet",
        }
    }

    fn content_type(self) -> &'static str {
        match self {
            Self::Json => "application/json; charset=utf-8",
            Self::Csv => "text/csv; charset=utf-8",
            Self::Parquet => "application/vnd.apache.parquet",
        }
    }
}

const EXPORT_COLUMNS: [&str; 12] = [
    "outcome_id",
    "settlement_time",
    "settlement_label",
    "anchor_type",
    "cutoff",
    "horizon_minutes",
    "estimator",
    "observation_timestamp",
    "affirmative_probability",
    "source_record_id",
    "staleness",
    "eligibility_status",
];

static EXPORT_SEQUENCE: AtomicU64 = AtomicU64::new(0);

const EXPORT_QUERY: &str = "SELECT coalesce(json_group_array(to_json(t)), '[]'::JSON)::VARCHAR FROM (SELECT outcome_id, settlement_time, settlement_label, anchor_type, cutoff, horizon_minutes, estimator, observation_timestamp, affirmative_probability, source_record_id, staleness, eligibility_status FROM forecast_observations WHERE (CAST(? AS INTEGER) IS NULL OR horizon_minutes = CAST(? AS INTEGER)) AND (CAST(? AS VARCHAR) IS NULL OR estimator = CAST(? AS VARCHAR)) AND (? = 'all' OR (eligibility_status = 'eligible' AND settlement_label IS NOT NULL)) ORDER BY outcome_id, horizon_minutes, estimator LIMIT ? OFFSET ?) t";

const MATCHED_HORIZONS_QUERY: &str = r#"
WITH requested AS (
  SELECT CAST(value AS INTEGER) AS horizon_minutes
  FROM unnest(string_split(?, ',')) AS requested_values(value)
), selected_estimator AS (
  SELECT CAST(? AS VARCHAR) AS estimator
), eligible AS (
  SELECT f.outcome_id, f.horizon_minutes,
         f.affirmative_probability AS p, f.settlement_label AS y,
         f.staleness
  FROM forecast_observations f
  JOIN requested r USING (horizon_minutes)
  CROSS JOIN selected_estimator e
  WHERE f.estimator = e.estimator
    AND f.eligibility_status = 'eligible'
    AND f.settlement_label IS NOT NULL
), matched AS (
  SELECT outcome_id
  FROM eligible
  GROUP BY outcome_id
  HAVING count(DISTINCT horizon_minutes) = (SELECT count(*) FROM requested)
), cohort AS (
  SELECT e.* FROM eligible e JOIN matched m USING (outcome_id)
), bins AS (
  SELECT horizon_minutes,
         least(9, CAST(floor(p * 10) AS INTEGER)) AS bin,
         count(*) AS n, avg(p) AS mean_probability, avg(y) AS observed_rate
  FROM cohort
  GROUP BY horizon_minutes, bin
), metrics AS (
  SELECT horizon_minutes, count(*) AS market_outcomes,
         count(staleness) AS staleness_count,
         quantile_cont(staleness, 0.5) AS staleness_p50,
         quantile_cont(staleness, 0.9) AS staleness_p90,
         count(*) FILTER (WHERE p <> 0.5) AS directional_scored_count,
         avg(CASE WHEN p = 0.5 THEN NULL
                  WHEN (p > 0.5) = (y = 1) THEN 1.0 ELSE 0.0 END) AS directional_accuracy,
         count(*) FILTER (WHERE p <> 0.5)::DOUBLE / count(*) AS directional_coverage,
         avg((p-y)*(p-y)) AS brier_score,
         CASE WHEN avg((0.5-y)*(0.5-y)) = 0 THEN NULL
              ELSE 1 - avg((p-y)*(p-y))/avg((0.5-y)*(0.5-y)) END AS brier_skill_score_50,
         avg(y-p) AS mean_signed_calibration_error,
         (SELECT sum(n*abs(mean_probability-observed_rate))/sum(n)
          FROM bins b WHERE b.horizon_minutes = c.horizon_minutes) AS ece,
         (SELECT max(abs(mean_probability-observed_rate))
          FROM bins b WHERE b.horizon_minutes = c.horizon_minutes) AS max_calibration_error
  FROM cohort c
  GROUP BY horizon_minutes
)
SELECT coalesce(json_group_array(to_json(t)), '[]'::JSON)::VARCHAR
FROM (
  SELECT r.horizon_minutes, e.estimator, 'matched' AS cohort_mode,
         coalesce(m.market_outcomes, 0) AS market_outcomes,
         (SELECT count(*) FROM matched) AS matched_outcome_count,
         NULL::INTEGER AS independent_event_count,
         'market_outcome; parent event clustering unavailable' AS bootstrap_unit,
         'equal weight per verified market outcome' AS weighting,
         coalesce(m.staleness_count, 0) AS staleness_count,
         m.staleness_p50, m.staleness_p90,
         coalesce(m.directional_scored_count, 0) AS directional_scored_count,
         m.directional_accuracy, m.directional_coverage,
         m.brier_score, m.brier_skill_score_50, m.ece,
         m.mean_signed_calibration_error, m.max_calibration_error,
         coalesce((
           SELECT json_group_array(to_json(b))
           FROM (
             SELECT bin/10.0 AS lower, (bin+1)/10.0 AS upper, n,
                    mean_probability, observed_rate,
                    greatest(0, (observed_rate + 3.8416/(2*n) -
                      1.96*sqrt(observed_rate*(1-observed_rate)/n + 3.8416/(4*n*n)))/(1+3.8416/n)) AS ci_low,
                    least(1, (observed_rate + 3.8416/(2*n) +
                      1.96*sqrt(observed_rate*(1-observed_rate)/n + 3.8416/(4*n*n)))/(1+3.8416/n)) AS ci_high
             FROM bins b WHERE b.horizon_minutes = r.horizon_minutes ORDER BY bin
           ) b
         ), '[]'::JSON) AS buckets
  FROM requested r CROSS JOIN selected_estimator e
  LEFT JOIN metrics m USING (horizon_minutes)
  ORDER BY r.horizon_minutes
) t
"#;

#[derive(Deserialize)]
struct OverviewQuery {
    days: Option<u32>,
    horizon_minutes: Option<u32>,
}

#[derive(Deserialize)]
struct HorizonQuery {
    cohort: Option<String>,
    horizons: Option<String>,
    estimator: Option<String>,
}

#[derive(Clone)]
enum Bindings {
    None,
    Market(u32),
    Page(u32, u32),
    Observations(u32, u32, Option<u32>, Option<String>, String),
    MarketPage(u32, u32, u32),
    Analysis(u32, u32),
    HorizonComparison(String, String),
    Export(u32, u32, Option<u32>, Option<String>, String),
}

fn meta(state: &AppState) -> ApiMeta {
    let ready = state.warehouse.as_ref().is_some_and(|path| path.exists());
    ApiMeta {
        api_version: "v1",
        methodology_version: METHODOLOGY_VERSION,
        dataset_revision: state.dataset_revision.clone(),
        generated_at_utc: chrono::Utc::now().to_rfc3339(),
        ready,
        warning: (!ready).then_some(
            "No analytical warehouse is configured; no analytical results are available.",
        ),
    }
}

fn execute_json(
    path: PathBuf,
    sql: &'static str,
    bindings: Bindings,
    interrupt_slot: Arc<Mutex<Option<Arc<duckdb::InterruptHandle>>>>,
) -> Result<Value, String> {
    let open_started = Instant::now();
    let config = duckdb::Config::default()
        .access_mode(duckdb::AccessMode::ReadOnly)
        .map_err(|_| "database configuration failed".to_string())?;
    let connection = duckdb::Connection::open_with_flags(path, config)
        .map_err(|_| "warehouse could not be opened".to_string())?;
    eprintln!("warehouse_open_ms={}", open_started.elapsed().as_millis());
    connection
        .execute_batch("SET TimeZone = 'UTC'")
        .map_err(|_| "warehouse timezone configuration failed".to_string())?;
    let interrupt_handle = connection.interrupt_handle();
    *interrupt_slot
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(interrupt_handle);
    let query_started = Instant::now();
    let json: String = match bindings {
        Bindings::None => connection.query_row(sql, [], |row| row.get(0)),
        Bindings::Market(id) => connection.query_row(sql, duckdb::params![id], |row| row.get(0)),
        Bindings::Page(limit, offset) => {
            connection.query_row(sql, duckdb::params![limit, offset], |row| row.get(0))
        }
        Bindings::Observations(limit, offset, horizon, estimator, cohort) => connection.query_row(
            sql,
            duckdb::params![
                horizon,
                horizon,
                estimator.as_deref(),
                estimator.as_deref(),
                cohort,
                limit,
                offset
            ],
            |row| row.get(0),
        ),
        Bindings::MarketPage(id, limit, offset) => {
            connection.query_row(sql, duckdb::params![id, limit, offset], |row| row.get(0))
        }
        Bindings::Analysis(days, horizon) => {
            connection.query_row(sql, duckdb::params![horizon, days, days, horizon], |row| {
                row.get(0)
            })
        }
        Bindings::HorizonComparison(horizons, estimator) => {
            connection.query_row(sql, duckdb::params![horizons, estimator], |row| row.get(0))
        }
        Bindings::Export(limit, offset, horizon, estimator, cohort) => connection.query_row(
            sql,
            duckdb::params![
                horizon,
                horizon,
                estimator.as_deref(),
                estimator.as_deref(),
                cohort,
                limit,
                offset
            ],
            |row| row.get(0),
        ),
    }
    .map_err(|error| {
        eprintln!("warehouse_query_error={error}");
        "warehouse query failed".to_string()
    })?;
    eprintln!("warehouse_query_ms={}", query_started.elapsed().as_millis());
    serde_json::from_str(&json).map_err(|_| "warehouse returned invalid JSON".to_string())
}

async fn query_response(state: Arc<AppState>, sql: &'static str, bindings: Bindings) -> Response {
    let meta_value = meta(&state);
    let Some(path) = state.warehouse.clone().filter(|path| path.exists()) else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({"meta": meta_value, "data": null})),
        )
            .into_response();
    };
    let permit = match state.queries.clone().try_acquire_owned() {
        Ok(permit) => permit,
        Err(_) => return (StatusCode::TOO_MANY_REQUESTS, Json(serde_json::json!({"meta": meta_value, "error": {"code": "query_capacity", "message": "Analytical query capacity is busy."}}))).into_response(),
    };
    let interrupt_slot = Arc::new(Mutex::new(None));
    let worker_interrupt_slot = interrupt_slot.clone();
    let mut job = task::spawn_blocking(move || {
        let _permit = permit;
        execute_json(path, sql, bindings, worker_interrupt_slot)
    });
    match timeout(Duration::from_secs(20), &mut job).await {
        Ok(Ok(Ok(data))) => (StatusCode::OK, Json(serde_json::json!({"meta": meta_value, "data": data}))).into_response(),
        Ok(Ok(Err(error))) => (StatusCode::SERVICE_UNAVAILABLE, Json(serde_json::json!({"meta": meta_value, "error": {"code": "warehouse_unavailable", "message": error}}))).into_response(),
        Ok(Err(_)) => (StatusCode::SERVICE_UNAVAILABLE, Json(serde_json::json!({"meta": meta_value, "error": {"code": "query_worker_failed", "message": "The analytical query worker failed."}}))).into_response(),
        Err(_) => {
            if let Some(handle) = interrupt_slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_ref() {
                handle.interrupt();
            }
            let _ = timeout(Duration::from_secs(2), &mut job).await;
            (StatusCode::GATEWAY_TIMEOUT, Json(serde_json::json!({"meta": meta_value, "error": {"code": "query_timeout", "message": "Analytical query exceeded 20 seconds and was interrupted."}}))).into_response()
        }
    }
}

async fn health() -> impl IntoResponse {
    (StatusCode::OK, Json(serde_json::json!({"status": "ok"})))
}

async fn ready(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let response = meta(&state);
    let status = if response.ready {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (status, Json(response))
}

async fn metadata(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    Json(meta(&state))
}

async fn overview(
    State(state): State<Arc<AppState>>,
    Query(query): Query<OverviewQuery>,
) -> Response {
    let days = query.days.unwrap_or(0);
    let horizon = query.horizon_minutes.unwrap_or(60);
    if !valid_overview_filters(days, horizon) {
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({"error": {"code": "invalid_filter", "message": "Use days in 0, 7, 30, 90 and a supported horizon_minutes value."}}))).into_response();
    }
    query_response(state, r#"
      WITH eligible AS (
        SELECT outcome_id, affirmative_probability AS p, settlement_label AS y,
               least(9, cast(floor(affirmative_probability * 10) AS INTEGER)) AS bin,
               horizon_minutes, estimator, anchor_type, settlement_time
        FROM forecast_observations
        WHERE horizon_minutes = ? AND estimator = 'last_complement_normalized_execution'
          AND eligibility_status = 'eligible' AND settlement_label IS NOT NULL
          AND (? = 0 OR CAST(settlement_time AS TIMESTAMP) >= (SELECT CAST(max(settlement_time) AS TIMESTAMP) FROM settlements) - (CAST(? AS INTEGER) * INTERVAL '1 DAY'))
      ), buckets AS (
        SELECT bin, count(*) AS n, avg(p) AS mean_probability, avg(y) AS observed_rate
        FROM eligible GROUP BY bin
      ), summary AS (
        SELECT count(*) AS market_outcomes, avg((p-y)*(p-y)) AS brier_score,
          CASE WHEN avg((0.5-y)*(0.5-y)) = 0 THEN NULL ELSE 1 - avg((p-y)*(p-y))/avg((0.5-y)*(0.5-y)) END AS brier_skill_score_50,
          avg(-(y * ln(greatest(1e-15, least(p, 1-1e-15))) + (1-y) * ln(greatest(1e-15, least(1-p, 1-1e-15))))) AS log_loss,
          avg(y-p) AS mean_signed_calibration_error,
          (SELECT sum(n*abs(mean_probability-observed_rate))/sum(n) FROM buckets) AS ece,
          (SELECT max(abs(mean_probability-observed_rate)) FROM buckets) AS max_calibration_error,
          sum((p-0.5)*(p-0.5))/count(*) AS sharpness_variance,
          CASE WHEN count(*) >= 30 THEN greatest(0, avg((p-y)*(p-y)) - 1.96 * stddev_samp((p-y)*(p-y))/sqrt(count(*))) ELSE NULL END AS brier_normal_ci_low,
          CASE WHEN count(*) >= 30 THEN least(1, avg((p-y)*(p-y)) + 1.96 * stddev_samp((p-y)*(p-y))/sqrt(count(*))) ELSE NULL END AS brier_normal_ci_high,
          coalesce((SELECT json_group_array(to_json(b)) FROM (
            SELECT bin/10.0 AS lower, (bin+1)/10.0 AS upper, n, mean_probability, observed_rate,
              greatest(0, (observed_rate + 3.8416/(2*n) - 1.96*sqrt(observed_rate*(1-observed_rate)/n + 3.8416/(4*n*n)))/(1+3.8416/n)) AS ci_low,
              least(1, (observed_rate + 3.8416/(2*n) + 1.96*sqrt(observed_rate*(1-observed_rate)/n + 3.8416/(4*n*n)))/(1+3.8416/n)) AS ci_high
            FROM buckets ORDER BY bin
          ) b), '[]'::JSON) AS buckets
        FROM eligible
      )
      SELECT json_object(
        'forecast_rows', (SELECT count(*) FROM forecast_observations),
        'verified_events', (SELECT count(*) FROM settlements WHERE settlement_label IS NOT NULL),
        'excluded_settlements', (SELECT count(*) FROM settlements WHERE settlement_label IS NULL),
        'execution_rows', (SELECT count(*) FROM executions),
        'lifecycle_rows', (SELECT count(*) FROM lifecycle_events),
        'outcome_candle_rows', (SELECT count(*) FROM outcome_candles),
        'data_start_utc', (SELECT min(observed_at)::VARCHAR FROM (
          SELECT event_timestamp AS observed_at FROM executions
          UNION ALL SELECT minute AS observed_at FROM outcome_candles
        ) coverage),
        'data_end_utc', (SELECT max(observed_at)::VARCHAR FROM (
          SELECT event_timestamp AS observed_at FROM executions
          UNION ALL SELECT minute AS observed_at FROM outcome_candles
        ) coverage),
          'calibration_summaries', (SELECT json_group_array(to_json(s)) FROM (SELECT ? AS horizon_minutes, 'last_complement_normalized_execution' AS estimator, 'first_verified_settlement' AS anchor_type, *, NULL::INTEGER AS independent_event_count FROM summary) s)
      )::VARCHAR
    "#, Bindings::Analysis(days, horizon)).await
}

fn valid_overview_filters(days: u32, horizon: u32) -> bool {
    const HORIZONS: [u32; 14] = [
        0, 1, 5, 15, 30, 60, 240, 720, 1440, 4320, 10080, 20160, 43200, 129600,
    ];
    [0, 7, 30, 90].contains(&days) && HORIZONS.contains(&horizon)
}

async fn calibration(State(state): State<Arc<AppState>>) -> Response {
    query_response(state, "SELECT coalesce(json_group_array(to_json(t)), '[]'::JSON)::VARCHAR FROM (SELECT * FROM calibration_summaries WHERE estimator = 'last_complement_normalized_execution' ORDER BY horizon_minutes) t", Bindings::None).await
}

async fn calibration_buckets(State(state): State<Arc<AppState>>) -> Response {
    query_response(state, "SELECT coalesce(json_group_array(to_json(t)), '[]'::JSON)::VARCHAR FROM (SELECT horizon_minutes, estimator, market_outcomes, independent_event_count, brier_score, ece, mean_signed_calibration_error, buckets FROM calibration_summaries WHERE estimator = 'last_complement_normalized_execution' ORDER BY horizon_minutes) t", Bindings::None).await
}

async fn metrics(State(state): State<Arc<AppState>>) -> Response {
    query_response(state, "SELECT coalesce(json_group_array(to_json(t)), '[]'::JSON)::VARCHAR FROM (SELECT * FROM calibration_summaries ORDER BY horizon_minutes, estimator) t", Bindings::None).await
}

async fn horizons(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HorizonQuery>,
) -> Response {
    match query.cohort.as_deref().unwrap_or("available") {
        "available" if query.horizons.is_some() || query.estimator.is_some() => {
            (StatusCode::BAD_REQUEST, Json(serde_json::json!({"error": {"code": "unsupported_available_filter", "message": "The available-cohort endpoint returns all estimator and horizon rows. Use cohort=matched for a selected horizon set."}}))).into_response()
        }
        "available" => query_response(state, r#"
            WITH freshness AS (
              SELECT horizon_minutes, estimator, count(staleness) AS staleness_count,
                     quantile_cont(staleness, 0.5) AS staleness_p50,
                     quantile_cont(staleness, 0.9) AS staleness_p90,
                     avg((0.5 - settlement_label) * (0.5 - settlement_label)) AS baseline_brier,
                     count(*) FILTER (WHERE affirmative_probability <> 0.5) AS directional_scored_count,
                     avg(CASE WHEN affirmative_probability = 0.5 THEN NULL
                              WHEN (affirmative_probability > 0.5) = (settlement_label = 1) THEN 1.0
                              ELSE 0.0 END) AS directional_accuracy,
                     count(*) FILTER (WHERE affirmative_probability <> 0.5)::DOUBLE / count(*) AS directional_coverage
              FROM forecast_observations
              WHERE eligibility_status = 'eligible'
                AND settlement_label IS NOT NULL
                AND staleness IS NOT NULL
              GROUP BY horizon_minutes, estimator
            )
            SELECT coalesce(json_group_array(to_json(t)), '[]'::JSON)::VARCHAR
            FROM (
              SELECT c.horizon_minutes, c.estimator, c.market_outcomes,
                     c.independent_event_count, c.brier_score, c.brier_ci_low,
                     c.brier_ci_high, c.ece, c.missing_observations,
                     c.stale_observations, coalesce(f.staleness_count, 0) AS staleness_count,
                     f.staleness_p50, f.staleness_p90,
                     CASE WHEN f.baseline_brier = 0 OR c.brier_score IS NULL THEN NULL
                          ELSE 1 - c.brier_score / f.baseline_brier END AS brier_skill_score_50,
                     coalesce(f.directional_scored_count, 0) AS directional_scored_count,
                     f.directional_accuracy, f.directional_coverage
              FROM calibration_summaries c
              LEFT JOIN freshness f USING (horizon_minutes, estimator)
              ORDER BY c.horizon_minutes, c.estimator
            ) t
        "#, Bindings::None).await,
        "matched" => {
            let Some(horizons) = parse_horizon_list(query.horizons.as_deref()) else {
                return (StatusCode::BAD_REQUEST, Json(serde_json::json!({"error": {"code": "invalid_horizon_set", "message": "Matched comparison requires 2 or more distinct supported horizons, for example horizons=60,240,1440."}}))).into_response();
            };
            let estimator = query.estimator.as_deref().unwrap_or("last_complement_normalized_execution");
            if !valid_export_filters(None, Some(estimator)) {
                return (StatusCode::BAD_REQUEST, Json(serde_json::json!({"error": {"code": "invalid_estimator", "message": "Use a supported forecast estimator."}}))).into_response();
            }
            let horizons_csv = horizons.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
            query_response(state, MATCHED_HORIZONS_QUERY, Bindings::HorizonComparison(horizons_csv, estimator.to_string())).await
        }
        _ => (StatusCode::BAD_REQUEST, Json(serde_json::json!({"error": {"code": "invalid_cohort_mode", "message": "Use cohort=available or cohort=matched."}}))).into_response(),
    }
}

fn parse_horizon_list(value: Option<&str>) -> Option<Vec<u32>> {
    let values = value?
        .split(',')
        .map(str::trim)
        .map(str::parse::<u32>)
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    if values.len() < 2
        || values.len() > 14
        || values
            .iter()
            .copied()
            .collect::<std::collections::HashSet<_>>()
            .len()
            != values.len()
        || values
            .iter()
            .any(|value| !valid_overview_filters(0, *value))
    {
        return None;
    }
    Some(values)
}

async fn observations(
    State(state): State<Arc<AppState>>,
    Query(page): Query<PageQuery>,
) -> Response {
    let limit = page.limit.unwrap_or(100).clamp(1, 10_001);
    let offset = page.offset.unwrap_or(0).min(1_000_000);
    let cohort = page.cohort.as_deref().unwrap_or("all");
    if !valid_export_filters(page.horizon_minutes, page.estimator.as_deref())
        || !valid_export_cohort(cohort)
    {
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({"error": {"code": "invalid_observation_filter", "message": "Use a supported horizon_minutes, estimator, and cohort (all or eligible)."}}))).into_response();
    }
    query_response(state, "SELECT coalesce(json_group_array(to_json(t)), '[]'::JSON)::VARCHAR FROM (SELECT outcome_id, settlement_time, cutoff, anchor_type, horizon_minutes, estimator, observation_timestamp, affirmative_probability, settlement_label, staleness, eligibility_status, source_record_id FROM forecast_observations WHERE (? IS NULL OR horizon_minutes = ?) AND (? IS NULL OR estimator = ?) AND (? = 'all' OR (eligibility_status = 'eligible' AND settlement_label IS NOT NULL)) ORDER BY settlement_time DESC, outcome_id, horizon_minutes, estimator LIMIT ? OFFSET ?) t", Bindings::Observations(limit, offset, page.horizon_minutes, page.estimator, cohort.to_string())).await
}

async fn markets(State(state): State<Arc<AppState>>, Query(page): Query<PageQuery>) -> Response {
    let limit = page.limit.unwrap_or(50).clamp(1, 500);
    let offset = page.offset.unwrap_or(0).min(1_000_000);
    query_response(state, r#"
        WITH selected_forecasts AS (
          SELECT outcome_id, settlement_time, settlement_label, cutoff,
                 observation_timestamp, affirmative_probability, staleness,
                 eligibility_status
          FROM forecast_observations
          WHERE horizon_minutes = 60
            AND estimator = 'last_complement_normalized_execution'
        ), pre_cutoff_trades AS (
          SELECT e.outcome_id, count(*) AS pre_cutoff_trade_count
          FROM executions e JOIN selected_forecasts f ON f.outcome_id = e.outcome_id
          WHERE f.eligibility_status = 'eligible' AND e.event_timestamp <= f.cutoff
          GROUP BY e.outcome_id
        )
        SELECT coalesce(json_group_array(to_json(t)), '[]'::JSON)::VARCHAR
        FROM (
          SELECT r.market_id, r.market_name, r.observed_sides, r.observed_tokens,
                 r.all_token_encodings_verified, r.first_observed_timestamp,
                 r.last_observed_timestamp, r.question_id, r.identity_status,
                 r.metadata_source, s.status AS settlement_status,
                 s.settlement_time, s.settlement_label,
                 f.cutoff AS forecast_cutoff,
                 f.observation_timestamp AS forecast_timestamp,
                 f.affirmative_probability AS forecast_probability,
                 f.staleness AS forecast_staleness,
                 f.eligibility_status AS forecast_eligibility,
                 coalesce(t.pre_cutoff_trade_count, 0) AS pre_cutoff_trade_count,
                 CASE WHEN f.affirmative_probability IS NULL OR s.settlement_label IS NULL THEN NULL
                      ELSE (f.affirmative_probability - s.settlement_label) *
                           (f.affirmative_probability - s.settlement_label) END AS individual_brier_loss,
                 CASE WHEN f.affirmative_probability IS NULL OR s.settlement_label IS NULL
                            OR f.affirmative_probability = 0.5 THEN NULL
                      ELSE ((f.affirmative_probability > 0.5) = (s.settlement_label = 1)) END AS classification_correct
          FROM outcome_registry r
          LEFT JOIN settlements s ON s.outcome_id = r.market_id
          LEFT JOIN selected_forecasts f ON f.outcome_id = r.market_id
          LEFT JOIN pre_cutoff_trades t ON t.outcome_id = r.market_id
          ORDER BY r.market_id
          LIMIT ? OFFSET ?
        ) t
    "#, Bindings::Page(limit, offset)).await
}

async fn market_detail(State(state): State<Arc<AppState>>, Path(id): Path<u32>) -> Response {
    query_response(state, "SELECT coalesce(to_json(t), '{}'::JSON)::VARCHAR FROM (SELECT * FROM outcome_registry WHERE market_id = ?) t", Bindings::Market(id)).await
}

async fn market_prices(
    State(state): State<Arc<AppState>>,
    Path(id): Path<u32>,
    Query(page): Query<PageQuery>,
) -> Response {
    let limit = page.limit.unwrap_or(1000).clamp(1, 5000);
    let offset = page.offset.unwrap_or(0).min(1_000_000);
    query_response(
        state,
        r#"
        WITH tokens AS (
          SELECT outcome_id, outcome_side, coin FROM outcome_tokens WHERE outcome_id = ?
        ), points AS (
          SELECT e.market_id, e.outcome_side, e.event_timestamp AS observed_at,
                 CASE WHEN e.outcome_side = 'YES' THEN e.execution_price
                      ELSE 1 - e.execution_price END AS affirmative_probability,
                 e.execution_price AS side_price, e.quantity, NULL::DOUBLE AS volume,
                 'execution' AS source_kind, e.coin, e.source_record_id
          FROM executions e JOIN tokens t
            ON t.outcome_id = e.outcome_id AND t.coin = e.coin
          UNION ALL
          SELECT t.outcome_id AS market_id, t.outcome_side, c.minute AS observed_at,
                 CASE WHEN t.outcome_side = 'YES' THEN CAST(c.close AS DOUBLE)
                      ELSE 1 - CAST(c.close AS DOUBLE) END AS affirmative_probability,
                 CAST(c.close AS DOUBLE) AS side_price, NULL::DOUBLE AS quantity,
                 CAST(c.volume AS DOUBLE) AS volume, 'candle_close' AS source_kind,
                 c.coin, NULL::VARCHAR AS source_record_id
          FROM outcome_candles c JOIN tokens t ON t.coin = c.coin
        )
        SELECT coalesce(json_group_array(to_json(t)), '[]'::JSON)::VARCHAR
        FROM (
          SELECT * FROM points ORDER BY observed_at DESC, source_kind LIMIT ? OFFSET ?
        ) t
    "#,
        Bindings::MarketPage(id, limit, offset),
    )
    .await
}

async fn market_forecasts(State(state): State<Arc<AppState>>, Path(id): Path<u32>) -> Response {
    query_response(state, "SELECT coalesce(json_group_array(to_json(t)), '[]'::JSON)::VARCHAR FROM (SELECT * FROM forecast_observations WHERE outcome_id = ? ORDER BY horizon_minutes, estimator) t", Bindings::Market(id)).await
}

async fn market_settlement(State(state): State<Arc<AppState>>, Path(id): Path<u32>) -> Response {
    query_response(state, "SELECT coalesce(to_json(t), '{}'::JSON)::VARCHAR FROM (SELECT * FROM settlements WHERE outcome_id = ?) t", Bindings::Market(id)).await
}

async fn market_settlement_evidence(
    State(state): State<Arc<AppState>>,
    Path(id): Path<u32>,
) -> Response {
    query_response(
        state,
        r#"
        SELECT coalesce(json_group_array(to_json(t)), '[]'::JSON)::VARCHAR
        FROM (
          SELECT outcome_id, outcome_side, coin,
                 CAST(timestamp AS TIMESTAMP)::VARCHAR AS event_timestamp,
                 CAST(price AS DOUBLE) AS payout, tx_hash,
                 count(*) AS source_rows,
                 list_slice(list_distinct(list(trade_id ORDER BY trade_id)), 1, 3) AS sample_trade_ids,
                 min(source_revision) AS source_revision,
                 min(source_file) AS source_file
          FROM settlement_evidence
          WHERE outcome_id = ?
          GROUP BY outcome_id, outcome_side, coin, timestamp, price, tx_hash
          ORDER BY event_timestamp, outcome_side, tx_hash
          LIMIT 100
        ) t
    "#,
        Bindings::Market(id),
    )
    .await
}

async fn settlements(
    State(state): State<Arc<AppState>>,
    Query(page): Query<PageQuery>,
) -> Response {
    let limit = page.limit.unwrap_or(100).clamp(1, 1000);
    let offset = page.offset.unwrap_or(0).min(1_000_000);
    query_response(state, "SELECT coalesce(json_group_array(to_json(t)), '[]'::JSON)::VARCHAR FROM (SELECT * FROM settlements ORDER BY settlement_time DESC, outcome_id LIMIT ? OFFSET ?) t", Bindings::Page(limit, offset)).await
}

async fn settlement_trends(State(state): State<Arc<AppState>>) -> Response {
    query_response(state, "SELECT coalesce(json_group_array(to_json(t)), '[]'::JSON)::VARCHAR FROM (SELECT CAST(CAST(settlement_time AS TIMESTAMP) AS DATE) AS settlement_date, status, count(*) AS outcomes FROM settlements GROUP BY 1, 2 ORDER BY 1, 2) t", Bindings::None).await
}

async fn bias(State(state): State<Arc<AppState>>) -> Response {
    query_response(state, "SELECT coalesce(json_group_array(to_json(t)), '[]'::JSON)::VARCHAR FROM (SELECT horizon_minutes, estimator, market_outcomes, mean_signed_calibration_error, max_calibration_error, ece FROM calibration_summaries ORDER BY horizon_minutes, estimator) t", Bindings::None).await
}

async fn segments(State(state): State<Arc<AppState>>) -> Response {
    (StatusCode::OK, Json(serde_json::json!({"meta": meta(&state), "data": [], "warning": "Source metadata does not yet provide verified event categories; no category comparison is fabricated."}))).into_response()
}

async fn recalibration_runs(State(state): State<Arc<AppState>>) -> Response {
    query_response(state, "SELECT coalesce(json_group_array(to_json(t)), '[]'::JSON)::VARCHAR FROM (SELECT * FROM recalibration_runs ORDER BY run_id, model) t", Bindings::None).await
}

async fn data_quality(State(state): State<Arc<AppState>>) -> Response {
    query_response(state, "SELECT json_object('settlements', (SELECT json_group_array(to_json(s)) FROM (SELECT status, count(*) AS outcomes FROM settlements GROUP BY status ORDER BY status) s), 'execution_rows', (SELECT count(*) FROM executions), 'lifecycle_rows', (SELECT count(*) FROM lifecycle_events), 'forecast_coverage', (SELECT json_group_array(to_json(f)) FROM (SELECT horizon_minutes, estimator, eligibility_status, count(*) AS rows FROM forecast_observations GROUP BY 1,2,3 ORDER BY 1,2,3) f))::VARCHAR", Bindings::None).await
}

async fn coverage(State(state): State<Arc<AppState>>) -> Response {
    query_response(state, "SELECT json_object('execution_days', (SELECT json_group_array(to_json(t)) FROM (SELECT CAST(CAST(event_timestamp AS TIMESTAMP) AS DATE) AS date, count(*) AS executions FROM executions GROUP BY 1 ORDER BY 1) t), 'candle_days', (SELECT json_group_array(to_json(c)) FROM (SELECT CAST(CAST(minute AS TIMESTAMP) AS DATE) AS date, count(*) AS candles, count(DISTINCT coin) AS tokens FROM outcome_candles GROUP BY 1 ORDER BY 1) c))::VARCHAR", Bindings::None).await
}

async fn filters(State(state): State<Arc<AppState>>) -> Response {
    query_response(state, "SELECT json_object('horizons_minutes', (SELECT list_sort(list_distinct(list(horizon_minutes))) FROM forecast_observations), 'estimators', (SELECT list_sort(list_distinct(list(estimator))) FROM forecast_observations), 'outcome_sides', ['NO', 'YES'])::VARCHAR", Bindings::None).await
}

async fn export_observations(
    State(state): State<Arc<AppState>>,
    Query(page): Query<PageQuery>,
) -> Response {
    let limit = page.limit.unwrap_or(1000).clamp(1, 10000);
    let offset = page.offset.unwrap_or(0).min(1_000_000);
    let format = match ExportFormat::parse(page.format.as_deref()) {
        Ok(format) => format,
        Err(()) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"error": {"code": "invalid_export_format", "message": "Use format=json, csv, or parquet."}})),
            )
                .into_response();
        }
    };
    let cohort = page.cohort.as_deref().unwrap_or("all").to_string();
    if !valid_export_filters(page.horizon_minutes, page.estimator.as_deref())
        || !valid_export_cohort(&cohort)
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": {"code": "invalid_export_filter", "message": "Use a supported horizon_minutes, estimator, and cohort filter."}})),
        )
            .into_response();
    }
    if format == ExportFormat::Json {
        let mut response = query_response(
            state.clone(),
            EXPORT_QUERY,
            Bindings::Export(
                limit,
                offset,
                page.horizon_minutes,
                page.estimator.clone(),
                cohort.clone(),
            ),
        )
        .await;
        set_export_metadata_headers(
            response.headers_mut(),
            &state,
            ExportMetadata {
                format,
                limit,
                offset,
                horizon: page.horizon_minutes,
                estimator: page.estimator.as_deref(),
                cohort: &cohort,
            },
        );
        return response;
    }
    export_binary_response(
        state,
        format,
        limit,
        offset,
        page.horizon_minutes,
        page.estimator,
        cohort,
    )
    .await
}

fn valid_export_filters(horizon: Option<u32>, estimator: Option<&str>) -> bool {
    let valid_horizon = horizon.is_none_or(|value| {
        [
            0, 1, 5, 15, 30, 60, 240, 720, 1440, 4320, 10080, 20160, 43200, 129600,
        ]
        .contains(&value)
    });
    let valid_estimator = estimator.is_none_or(|value| {
        [
            "last_native_affirmative_execution",
            "last_complement_normalized_execution",
            "trailing_60m_vwap",
            "trailing_60m_median",
            "completed_affirmative_candle_close",
        ]
        .contains(&value)
    });
    valid_horizon && valid_estimator
}

fn valid_export_cohort(cohort: &str) -> bool {
    matches!(cohort, "all" | "eligible")
}

struct ExportMetadata<'a> {
    format: ExportFormat,
    limit: u32,
    offset: u32,
    horizon: Option<u32>,
    estimator: Option<&'a str>,
    cohort: &'a str,
}

fn set_export_metadata_headers(
    headers: &mut axum::http::HeaderMap,
    state: &AppState,
    metadata: ExportMetadata<'_>,
) {
    for (name, value) in [
        ("x-data-source", "Hydromancer/hyperliquid-reservoir"),
        ("x-dataset-revision", state.dataset_revision.as_str()),
        ("x-methodology-version", METHODOLOGY_VERSION),
        ("x-export-format", metadata.format.extension()),
        ("x-export-date-range", "all-available"),
    ] {
        if let (Ok(name), Ok(value)) = (
            header::HeaderName::from_bytes(name.as_bytes()),
            HeaderValue::from_str(value),
        ) {
            headers.insert(name, value);
        }
    }
    let generated = chrono::Utc::now().to_rfc3339();
    if let Ok(value) = HeaderValue::from_str(&generated) {
        headers.insert("x-generated-at-utc", value);
    }
    headers.insert(
        "x-export-limit",
        HeaderValue::from_str(&metadata.limit.to_string()).expect("integer header is valid"),
    );
    headers.insert(
        "x-export-offset",
        HeaderValue::from_str(&metadata.offset.to_string()).expect("integer header is valid"),
    );
    if let Ok(value) = HeaderValue::from_str(metadata.cohort) {
        headers.insert("x-export-cohort", value);
    }
    if let Some(value) = metadata.horizon {
        headers.insert(
            "x-forecast-horizon-minutes",
            HeaderValue::from_str(&value.to_string()).expect("integer header is valid"),
        );
    }
    if let Some(value) = metadata
        .estimator
        .and_then(|value| HeaderValue::from_str(value).ok())
    {
        headers.insert("x-forecast-estimator", value);
    }
    if metadata.format != ExportFormat::Json {
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static(metadata.format.content_type()),
        );
    }
    if let Ok(value) = HeaderValue::from_str(&format!(
        "attachment; filename=\"hip4-observations.{}\"",
        metadata.format.extension()
    )) {
        headers.insert(header::CONTENT_DISPOSITION, value);
    }
}

fn json_rows_to_csv(value: Value) -> Result<Vec<u8>, String> {
    let rows = value
        .as_array()
        .ok_or_else(|| "warehouse returned an invalid export result".to_string())?;
    let mut csv = String::new();
    csv.push_str(&EXPORT_COLUMNS.join(","));
    csv.push('\n');
    for row in rows {
        for (index, column) in EXPORT_COLUMNS.iter().enumerate() {
            if index > 0 {
                csv.push(',');
            }
            let field = match row.get(*column) {
                None | Some(Value::Null) => String::new(),
                Some(Value::String(value)) => value.clone(),
                Some(value) => serde_json::to_string(value)
                    .map_err(|_| "could not encode CSV field".to_string())?,
            };
            if field
                .chars()
                .any(|character| matches!(character, ',' | '"' | '\n' | '\r'))
            {
                csv.push('"');
                for character in field.chars() {
                    if character == '"' {
                        csv.push('"');
                    }
                    csv.push(character);
                }
                csv.push('"');
            } else {
                csv.push_str(&field);
            }
        }
        csv.push('\n');
    }
    Ok(csv.into_bytes())
}

fn sql_string_literal(value: &str) -> String {
    value.replace('\'', "''")
}

fn create_export_directory() -> Result<PathBuf, String> {
    for _ in 0..8 {
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "system clock is before the Unix epoch".to_string())?
            .as_nanos();
        let sequence = EXPORT_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let directory = env::temp_dir().join(format!(
            "hip4-export-{}-{timestamp}-{sequence}",
            std::process::id()
        ));
        match fs::create_dir(&directory) {
            Ok(()) => return Ok(directory),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err("could not create a temporary export directory".to_string()),
        }
    }
    Err("could not allocate a unique export directory".to_string())
}

fn execute_parquet_export(
    warehouse: PathBuf,
    limit: u32,
    offset: u32,
    horizon: Option<u32>,
    estimator: Option<String>,
    cohort: String,
    interrupt_slot: Arc<Mutex<Option<Arc<duckdb::InterruptHandle>>>>,
) -> Result<Vec<u8>, String> {
    let directory = create_export_directory()?;
    let output = directory.join("observations.parquet");
    let result = (|| {
        let connection = duckdb::Connection::open_in_memory()
            .map_err(|_| "could not initialize the Parquet exporter".to_string())?;
        connection
            .execute_batch("SET TimeZone = 'UTC'")
            .map_err(|_| "could not configure export timezone".to_string())?;
        let warehouse_literal = sql_string_literal(&warehouse.to_string_lossy());
        connection
            .execute_batch(&format!(
                "ATTACH DATABASE '{warehouse_literal}' AS source (READ_ONLY)"
            ))
            .map_err(|_| "could not attach the read-only warehouse".to_string())?;
        *interrupt_slot
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(connection.interrupt_handle());
        let output_literal = sql_string_literal(&output.to_string_lossy());
        let mut filters = Vec::new();
        if let Some(horizon) = horizon {
            filters.push(format!("horizon_minutes = {horizon}"));
        }
        if let Some(estimator) = estimator.as_deref() {
            filters.push(format!("estimator = '{}'", sql_string_literal(estimator)));
        }
        if cohort == "eligible" {
            filters.push("eligibility_status = 'eligible' AND settlement_label IS NOT NULL".into());
        }
        let filter_sql = if filters.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", filters.join(" AND "))
        };
        connection
            .execute_batch(&format!(
                "COPY (SELECT {} FROM source.forecast_observations {filter_sql} ORDER BY outcome_id, horizon_minutes, estimator LIMIT {limit} OFFSET {offset}) TO '{output_literal}' (FORMAT PARQUET)",
                EXPORT_COLUMNS.join(", "),
            ))
            .map_err(|_| "Parquet export query failed".to_string())?;
        fs::read(&output).map_err(|_| "could not read the generated Parquet export".to_string())
    })();
    let _ = fs::remove_dir_all(&directory);
    result
}

async fn export_binary_response(
    state: Arc<AppState>,
    format: ExportFormat,
    limit: u32,
    offset: u32,
    horizon: Option<u32>,
    estimator: Option<String>,
    cohort: String,
) -> Response {
    let metadata = meta(&state);
    let Some(path) = state.warehouse.clone().filter(|path| path.exists()) else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({"meta": metadata, "data": null})),
        )
            .into_response();
    };
    let permit = match state.queries.clone().try_acquire_owned() {
        Ok(permit) => permit,
        Err(_) => {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(serde_json::json!({"meta": metadata, "error": {"code": "query_capacity", "message": "Analytical query capacity is busy."}})),
            )
                .into_response();
        }
    };
    let interrupt_slot = Arc::new(Mutex::new(None));
    let worker_interrupt_slot = interrupt_slot.clone();
    let worker_estimator = estimator.clone();
    let worker_cohort = cohort.clone();
    let mut job = task::spawn_blocking(move || {
        let _permit = permit;
        match format {
            ExportFormat::Csv => execute_json(
                path,
                EXPORT_QUERY,
                Bindings::Export(
                    limit,
                    offset,
                    horizon,
                    worker_estimator.clone(),
                    worker_cohort.clone(),
                ),
                worker_interrupt_slot,
            )
            .and_then(json_rows_to_csv),
            ExportFormat::Parquet => execute_parquet_export(
                path,
                limit,
                offset,
                horizon,
                worker_estimator,
                worker_cohort,
                worker_interrupt_slot,
            ),
            ExportFormat::Json => Err("JSON exports use the JSON response path".to_string()),
        }
    });
    let bytes = match timeout(Duration::from_secs(20), &mut job).await {
        Ok(Ok(Ok(bytes))) => bytes,
        Ok(Ok(Err(message))) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({"meta": metadata, "error": {"code": "export_failed", "message": message}})),
            )
                .into_response();
        }
        Ok(Err(_)) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({"meta": metadata, "error": {"code": "export_worker_failed", "message": "The export worker failed."}})),
            )
                .into_response();
        }
        Err(_) => {
            if let Some(handle) = interrupt_slot
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .as_ref()
            {
                handle.interrupt();
            }
            let _ = timeout(Duration::from_secs(2), &mut job).await;
            return (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({"meta": metadata, "error": {"code": "export_timeout", "message": "Research export exceeded 20 seconds and was interrupted."}})),
            )
                .into_response();
        }
    };
    let mut response = Response::new(Body::from(bytes));
    *response.status_mut() = StatusCode::OK;
    set_export_metadata_headers(
        response.headers_mut(),
        &state,
        ExportMetadata {
            format,
            limit,
            offset,
            horizon,
            estimator: estimator.as_deref(),
            cohort: &cohort,
        },
    );
    response
}

async fn cors(request: Request<Body>, next: Next) -> Response {
    if request.method() == Method::OPTIONS {
        let mut response = StatusCode::NO_CONTENT.into_response();
        set_cors(response.headers_mut());
        return response;
    }
    let mut response = next.run(request).await;
    set_cors(response.headers_mut());
    response
}

fn set_cors(headers: &mut axum::http::HeaderMap) {
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, OPTIONS"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("content-type"),
    );
    headers.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("Content-Disposition, X-Data-Source, X-Dataset-Revision, X-Methodology-Version, X-Generated-At-UTC, X-Export-Format, X-Export-Date-Range, X-Export-Limit, X-Export-Offset, X-Forecast-Horizon-Minutes, X-Forecast-Estimator, X-Export-Cohort"),
    );
    headers.insert(
        header::ACCESS_CONTROL_MAX_AGE,
        HeaderValue::from_static("600"),
    );
}

async fn openapi() -> impl IntoResponse {
    let routes = [
        ("/health", "Process health"),
        ("/ready", "Warehouse readiness"),
        ("/api/v1/overview", "Coverage and calibration overview"),
        ("/api/v1/calibration", "Reliability summaries"),
        (
            "/api/v1/calibration/buckets",
            "Reliability bins and uncertainty",
        ),
        (
            "/api/v1/calibration/observations",
            "Underlying point-in-time observations",
        ),
        ("/api/v1/metrics", "Statistical metric summaries"),
        ("/api/v1/horizons", "Forecast horizon comparisons"),
        ("/api/v1/markets", "Market registry"),
        ("/api/v1/markets/{id}", "Market detail"),
        (
            "/api/v1/markets/{id}/prices",
            "Observed execution and candle price history",
        ),
        (
            "/api/v1/markets/{id}/forecasts",
            "Market-level forecast observations",
        ),
        ("/api/v1/markets/{id}/settlement", "Settlement evidence"),
        (
            "/api/v1/markets/{id}/settlement/evidence",
            "Grouped source settlement payout records",
        ),
        ("/api/v1/settlements", "Canonical settlement decisions"),
        ("/api/v1/settlements/trends", "Settlement trend counts"),
        ("/api/v1/bias", "Signed and absolute calibration bias"),
        ("/api/v1/segments", "Segment comparisons"),
        (
            "/api/v1/recalibration/runs",
            "Out-of-sample recalibration runs",
        ),
        ("/api/v1/data-quality", "Eligibility and evidence quality"),
        ("/api/v1/coverage", "Time coverage"),
        ("/api/v1/filters", "Available analysis filters"),
        ("/api/v1/metadata", "Dataset and method metadata"),
        ("/api/v1/export", "Paginated research data export"),
    ];
    let mut paths = routes
        .into_iter()
        .map(|(path, summary)| {
            let mut operation = serde_json::json!({
                "summary": summary,
                "responses": {"200": {"description": "Successful response"}, "default": {"description": "Structured API error"}}
            });
            if path.contains("{id}") {
                operation["parameters"] = serde_json::json!([{
                    "name": "id", "in": "path", "required": true, "schema": {"type": "integer", "minimum": 0}
                }]);
            }
            if path == "/api/v1/horizons" {
                operation["parameters"] = serde_json::json!([
                    {"name": "cohort", "in": "query", "required": false, "schema": {"type": "string", "enum": ["available", "matched"], "default": "available"}},
                    {"name": "horizons", "in": "query", "required": false, "schema": {"type": "string"}, "description": "Comma-separated distinct supported horizons; required for matched mode."},
                    {"name": "estimator", "in": "query", "required": false, "schema": {"type": "string"}, "description": "Forecast estimator for matched mode."}
                ]);
            }
            if path == "/api/v1/calibration/observations" {
                operation["parameters"] = serde_json::json!([
                    {"name": "limit", "in": "query", "required": false, "schema": {"type": "integer", "minimum": 1, "maximum": 10001, "default": 100}},
                    {"name": "offset", "in": "query", "required": false, "schema": {"type": "integer", "minimum": 0, "maximum": 1000000, "default": 0}},
                    {"name": "horizon_minutes", "in": "query", "required": false, "schema": {"type": "integer"}, "description": "Optional supported settlement-relative forecast horizon."},
                    {"name": "estimator", "in": "query", "required": false, "schema": {"type": "string"}, "description": "Optional supported probability estimator."}
                    ,{"name": "cohort", "in": "query", "required": false, "schema": {"type": "string", "enum": ["all", "eligible"], "default": "all"}, "description": "Return all status rows or only forecasts eligible for binary analysis."}
                ]);
            }
            (path.to_string(), serde_json::json!({"get": operation}))
        })
        .collect::<serde_json::Map<String, Value>>();
    paths.insert(
        "/api-docs/openapi.json".into(),
        serde_json::json!({"get": {"summary": "OpenAPI definition", "responses": {"200": {"description": "OpenAPI 3.1 document"}}}}),
    );
    Json(serde_json::json!({
        "openapi": "3.1.0",
        "info": {"title": "HIP-4 Settlement Research API", "version": "v1"},
        "paths": paths
    }))
}

#[tokio::main]
async fn main() {
    let warehouse = env::var_os("HIP4_WAREHOUSE").map(PathBuf::from);
    let state = Arc::new(AppState {
        warehouse,
        dataset_revision: env::var("HIP4_DATASET_REVISION")
            .unwrap_or_else(|_| "unavailable".into()),
        queries: Arc::new(Semaphore::new(4)),
    });
    let app = Router::new()
        .route("/health", get(health))
        .route("/ready", get(ready))
        .route("/api-docs/openapi.json", get(openapi))
        .route("/api/v1/metadata", get(metadata))
        .route("/api/v1/overview", get(overview))
        .route("/api/v1/calibration", get(calibration))
        .route("/api/v1/calibration/buckets", get(calibration_buckets))
        .route("/api/v1/calibration/observations", get(observations))
        .route("/api/v1/metrics", get(metrics))
        .route("/api/v1/horizons", get(horizons))
        .route("/api/v1/markets", get(markets))
        .route("/api/v1/markets/{id}", get(market_detail))
        .route("/api/v1/markets/{id}/prices", get(market_prices))
        .route("/api/v1/markets/{id}/forecasts", get(market_forecasts))
        .route("/api/v1/markets/{id}/settlement", get(market_settlement))
        .route(
            "/api/v1/markets/{id}/settlement/evidence",
            get(market_settlement_evidence),
        )
        .route("/api/v1/settlements", get(settlements))
        .route("/api/v1/settlements/trends", get(settlement_trends))
        .route("/api/v1/bias", get(bias))
        .route("/api/v1/segments", get(segments))
        .route("/api/v1/recalibration/runs", get(recalibration_runs))
        .route("/api/v1/data-quality", get(data_quality))
        .route("/api/v1/coverage", get(coverage))
        .route("/api/v1/filters", get(filters))
        .route("/api/v1/export", get(export_observations))
        .layer(middleware::from_fn(cors))
        .with_state(state);
    let address = env::var("HIP4_API_ADDR").unwrap_or_else(|_| "127.0.0.1:8080".into());
    let listener = tokio::net::TcpListener::bind(&address)
        .await
        .expect("bind API listener");
    println!("HIP-4 API listening on {address}");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("serve API");
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        let mut terminate =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                .expect("register SIGTERM handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {},
            _ = terminate.recv() => {},
        }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c()
        .await
        .expect("register Ctrl-C handler");
}

#[cfg(test)]
mod tests {
    use super::{
        ExportFormat, json_rows_to_csv, parse_horizon_list, valid_export_cohort,
        valid_export_filters, valid_overview_filters,
    };
    use serde_json::json;

    #[test]
    fn export_formats_are_explicit_and_case_insensitive() {
        assert_eq!(ExportFormat::parse(None), Ok(ExportFormat::Json));
        assert_eq!(ExportFormat::parse(Some("CSV")), Ok(ExportFormat::Csv));
        assert_eq!(
            ExportFormat::parse(Some("parquet")),
            Ok(ExportFormat::Parquet)
        );
        assert!(ExportFormat::parse(Some("xml")).is_err());
    }

    #[test]
    fn export_filters_reject_unknown_horizons_and_estimators() {
        assert!(valid_export_filters(
            Some(60),
            Some("last_complement_normalized_execution")
        ));
        assert!(valid_export_filters(None, None));
        assert!(!valid_export_filters(Some(61), None));
        assert!(!valid_export_filters(None, Some("unverified_estimator")));
        assert!(super::valid_export_cohort("eligible"));
        assert!(super::valid_export_cohort("all"));
        assert!(!super::valid_export_cohort("ineligible"));
    }

    #[test]
    fn matched_cohort_requires_distinct_supported_horizons() {
        assert_eq!(
            parse_horizon_list(Some("60, 240,1440")),
            Some(vec![60, 240, 1440])
        );
        assert!(parse_horizon_list(None).is_none());
        assert!(parse_horizon_list(Some("60")).is_none());
        assert!(parse_horizon_list(Some("60,60")).is_none());
        assert!(parse_horizon_list(Some("60,61")).is_none());
        assert!(parse_horizon_list(Some("60,240; DROP TABLE settlements")).is_none());
    }

    #[test]
    fn csv_export_escapes_fields_and_keeps_the_declared_schema() {
        let rows = json!([{
            "outcome_id": "market, \"A\"",
            "settlement_label": 1,
            "anchor_type": null
        }]);
        let csv = String::from_utf8(json_rows_to_csv(rows).unwrap()).unwrap();
        assert!(csv.starts_with("outcome_id,settlement_time,settlement_label,anchor_type,"));
        assert!(csv.contains("\"market, \"\"A\"\"\",,1,"));
        assert_eq!(csv.lines().count(), 2);
    }

    #[test]
    fn accepts_supported_date_ranges_and_forecast_horizons() {
        for days in [0, 7, 30, 90] {
            for horizon in [
                0, 1, 5, 15, 30, 60, 240, 720, 1440, 4320, 10080, 20160, 43200, 129600,
            ] {
                assert!(valid_overview_filters(days, horizon));
            }
        }
    }

    #[test]
    fn rejects_unsupported_filters() {
        assert!(!valid_overview_filters(1, 60));
        assert!(!valid_overview_filters(0, 10));
        assert!(!valid_overview_filters(u32::MAX, u32::MAX));
        assert!(valid_export_cohort("all"));
        assert!(valid_export_cohort("eligible"));
        assert!(!valid_export_cohort("unknown"));
    }
}
