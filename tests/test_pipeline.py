from datetime import date

from hip4_research import pipeline


def test_full_history_bounds_come_from_the_current_remote_file_inventory(tmp_path, monkeypatch):
    inventories = {
        "hip4_fills": (
            [
                {"path": "hip4_fills/hip4_fills_2026-05.parquet"},
                {"path": "hip4_fills/hip4_fills_2026-11.parquet"},
            ],
            "fills-revision",
        ),
        "candles_1m": (
            [
                {"path": "candles_1m/candles_1m_2026-05-02.parquet"},
                {"path": "candles_1m/candles_1m_2026-12-03.parquet"},
            ],
            "candles-revision",
        ),
    }
    calls = []
    monkeypatch.setattr(pipeline, "list_files", lambda table: inventories[table])
    monkeypatch.setattr(pipeline, "_sample_range", lambda start, end, data_dir, found, *, mode: calls.append((start, end, data_dir, found, mode)))

    pipeline.full(tmp_path)

    assert len(calls) == 1
    start, end, data_dir, found, mode = calls[0]
    assert (start, end) == (date(2026, 5, 1), date(2026, 12, 4))
    assert data_dir == tmp_path
    assert found == inventories
    assert mode == "full"


def test_active_ingestion_manifest_does_not_conflate_sample_and_full_runs(tmp_path):
    manifest_dir = tmp_path / "manifests"
    manifest_dir.mkdir()
    (manifest_dir / "sample.json").write_text('{"mode":"sample"}\n')
    (manifest_dir / "full.json").write_text('{"mode":"full"}\n')

    # Without an active marker, retain compatibility with the historical quick-start manifest.
    assert pipeline._ingestion_request(tmp_path) == {"mode": "sample"}

    (manifest_dir / "ingestion.json").write_text('{"mode":"sample"}\n')
    assert pipeline._ingestion_request(tmp_path) == {"mode": "sample"}


def test_sample_range_records_mode_specific_and_active_manifests(tmp_path, monkeypatch):
    inventory = {
        "hip4_fills": ([{"path": "hip4_fills/hip4_fills_2026-05.parquet"}], "fills-revision"),
        "candles_1m": ([{"path": "candles_1m/candles_1m_2026-05-02.parquet"}], "candles-revision"),
    }
    monkeypatch.setattr(pipeline, "selected_files", lambda table, files, start, end: files)
    monkeypatch.setattr(pipeline, "download", lambda table, files, revision, data_dir: [data_dir / table / "part.parquet"])
    monkeypatch.setattr(pipeline, "inspect", lambda paths: {"rows": 1})

    pipeline._sample_range(date(2026, 5, 1), date(2026, 6, 1), tmp_path, inventory, mode="full")

    manifest_dir = tmp_path / "manifests"
    full_manifest = (manifest_dir / "full.json").read_text()
    assert '"mode": "full"' in full_manifest
    assert (manifest_dir / "ingestion.json").read_text() == full_manifest
    assert not (manifest_dir / "sample.json").exists()
