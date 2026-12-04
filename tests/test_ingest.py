import hashlib
import json
import threading
import time
from datetime import date

from hip4_research import ingest
from hip4_research.ingest import (
    _matches_manifest,
    _source_sha256,
    file_coverage,
    selected_files,
)


def test_manifest_skip_requires_matching_file_checksum_and_revision(tmp_path):
    target = tmp_path / "candles_2026-05-02.parquet"
    original = b"abcd"
    target.write_bytes(original)
    record = {
        "revision": "rev-1",
        "size": len(original),
        "sha256": hashlib.sha256(original).hexdigest(),
    }

    assert _matches_manifest(target, record, "rev-1", len(original))
    assert not _matches_manifest(target, record, "rev-1", len(original), "0" * 64)
    target.write_bytes(b"wxyz")  # Same length, corrupted content.
    assert not _matches_manifest(target, record, "rev-1", len(original))
    target.write_bytes(original)
    assert not _matches_manifest(target, record, "rev-2", len(original))
    assert not _matches_manifest(target, {"revision": "rev-1", "size": 4}, "rev-1", 4)


def test_remote_source_hash_is_used_only_when_it_is_a_sha256_digest():
    digest = "a" * 64
    assert _source_sha256({"lfs": {"oid": f"sha256:{digest}"}}) == digest
    assert _source_sha256({"sha256": digest}) == digest
    assert _source_sha256({"oid": "git-blob-sha1"}) is None


def test_source_file_coverage_handles_month_and_day_partitions():
    assert file_coverage({"path": "hip4_fills/hip4_fills_2026-12.parquet"}) == (
        date(2026, 12, 1),
        date(2027, 1, 1),
    )
    assert file_coverage({"path": "candles_1m/candles_1m_2026-05-02.parquet"}) == (
        date(2026, 5, 2),
        date(2026, 5, 3),
    )
    assert file_coverage({"path": "README.md"}) is None


def test_date_selection_includes_overlapping_month_and_day_files():
    files = [
        {"path": "hip4_fills/hip4_fills_2026-05.parquet"},
        {"path": "hip4_fills/hip4_fills_2026-06.parquet"},
        {"path": "hip4_fills/hip4_fills_2026-07.parquet"},
    ]
    assert [item["path"] for item in selected_files("hip4_fills", files, date(2026, 5, 31), date(2026, 6, 2))] == [
        "hip4_fills/hip4_fills_2026-05.parquet",
        "hip4_fills/hip4_fills_2026-06.parquet",
    ]


def test_downloads_use_bounded_parallelism_and_persist_each_manifest_entry(tmp_path, monkeypatch):
    lock = threading.Lock()
    active = 0
    maximum = 0

    def fake_download(item, revision, target):
        nonlocal active, maximum
        with lock:
            active += 1
            maximum = max(maximum, active)
        time.sleep(0.02)
        content = item["path"].encode()
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
        with lock:
            active -= 1
        return {
            "path": item["path"],
            "local_path": str(target),
            "size": len(content),
            "sha256": hashlib.sha256(content).hexdigest(),
            "revision": revision,
            "downloaded_at": "2026-12-04T00:00:00Z",
        }

    monkeypatch.setattr(ingest, "_download_one", fake_download)
    items = [{"path": f"candles_1m/candles_1m_2026-05-{day:02d}.parquet", "size": 20} for day in range(1, 9)]
    paths = ingest.download("candles_1m", items, "rev-1", tmp_path / "data")

    assert len(paths) == 8
    assert 1 < maximum <= ingest.DOWNLOAD_WORKERS
    manifest = tmp_path / "data" / "manifests" / "candles_1m.jsonl"
    entries = [json.loads(line) for line in manifest.read_text().splitlines()]
    assert len(entries) == 8
    assert {entry["revision"] for entry in entries} == {"rev-1"}
