from __future__ import annotations

import hashlib
import json
import re
import shutil
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date
from pathlib import Path

import polars as pl

DATASET = "Hydromancer/hyperliquid-reservoir"
API = f"https://huggingface.co/api/datasets/{DATASET}/tree/main"
BASE = f"https://huggingface.co/datasets/{DATASET}/resolve/main"
TABLES = {"hip4_fills": "hip4_fills/", "candles_1m": "candles_1m/"}
DOWNLOAD_WORKERS = 4


def list_files(table: str) -> tuple[list[dict], str]:
    if table not in TABLES:
        raise ValueError(f"Unsupported table: {table}")
    url = f"{API}/{TABLES[table]}?recursive=true&expand=true"
    files = []
    revision = "unknown"
    while url:
        req = urllib.request.Request(url, headers={"User-Agent": "hip4-research/0.1"})
        with urllib.request.urlopen(req, timeout=30) as response:
            page = json.load(response)
            files.extend(page)
            link = response.headers.get("Link", "")
        match = re.search(r'<([^>]+)>;\s*rel="next"', link)
        url = match.group(1) if match else ""
    info_req = urllib.request.Request(f"https://huggingface.co/api/datasets/{DATASET}", headers={"User-Agent": "hip4-research/0.1"})
    with urllib.request.urlopen(info_req, timeout=30) as response:
        revision = json.load(response).get("sha", "unknown")
    return [item for item in files if item.get("type") == "file" and item["path"].endswith(".parquet")], revision


def selected_files(table: str, files: list[dict], start: date, end: date) -> list[dict]:
    chosen = []
    for item in files:
        name = Path(item["path"]).stem
        marker = name.rsplit("_", 1)[-1]
        if len(marker) == 7:  # monthly execution files
            first = date.fromisoformat(marker + "-01")
            last = date(first.year + (first.month == 12), first.month % 12 + 1, 1)
            overlaps = first < end and last > start
        else:
            try:
                day = date.fromisoformat(marker)
            except ValueError:
                continue
            overlaps = start <= day < end
        if overlaps:
            chosen.append(item)
    return sorted(chosen, key=lambda item: item["path"])


def file_coverage(item: dict) -> tuple[date, date] | None:
    """Return a date file's half-open coverage interval from its published name."""
    marker = Path(item["path"]).stem.rsplit("_", 1)[-1]
    if re.fullmatch(r"\d{4}-\d{2}", marker):
        first = date.fromisoformat(f"{marker}-01")
        end = date(first.year + (first.month == 12), first.month % 12 + 1, 1)
        return first, end
    try:
        first = date.fromisoformat(marker)
    except ValueError:
        return None
    return first, date.fromordinal(first.toordinal() + 1)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def _source_sha256(item: dict) -> str | None:
    lfs = item.get("lfs")
    value = lfs.get("oid") if isinstance(lfs, dict) else item.get("sha256")
    if not isinstance(value, str):
        return None
    value = value.removeprefix("sha256:")
    return value.lower() if re.fullmatch(r"[0-9a-fA-F]{64}", value) else None


def _matches_manifest(
    target: Path,
    record: dict,
    revision: str,
    expected_size: int | None,
    source_sha256: str | None = None,
) -> bool:
    try:
        if not target.is_file() or record.get("revision") != revision:
            return False
        size = target.stat().st_size
    except OSError:
        return False
    if size == 0 or (expected_size is not None and size != expected_size) or record.get("size") != size:
        return False
    expected_hash = record.get("sha256")
    try:
        actual_hash = _sha256(target)
        return bool(expected_hash) and actual_hash == expected_hash and (
            source_sha256 is None or actual_hash == source_sha256
        )
    except OSError:
        return False


def _download_one(item: dict, revision: str, target: Path) -> dict:
    relative = item["path"]
    url = f"{BASE}/{relative}"
    temp = target.with_suffix(".parquet.part")
    error: Exception | None = None
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "hip4-research/0.1"})
            digest = hashlib.sha256()
            with urllib.request.urlopen(req, timeout=120) as response, temp.open("wb") as out:
                while chunk := response.read(1024 * 1024):
                    out.write(chunk)
                    digest.update(chunk)
            if item.get("size") and temp.stat().st_size != item["size"]:
                raise OSError(f"Expected {item['size']} bytes, received {temp.stat().st_size}")
            source_sha256 = _source_sha256(item)
            if source_sha256 is not None and digest.hexdigest() != source_sha256:
                raise OSError("Downloaded file checksum does not match the source SHA-256")
            # Validate Parquet metadata before replacing a previously valid file.
            pl.scan_parquet(str(temp)).collect_schema()
            target.parent.mkdir(parents=True, exist_ok=True)
            temp.replace(target)
            return {
                "path": relative,
                "local_path": str(target),
                "size": target.stat().st_size,
                "sha256": digest.hexdigest(),
                "source_sha256": source_sha256,
                "revision": revision,
                "downloaded_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            }
        except (OSError, urllib.error.URLError, pl.exceptions.PolarsError) as exc:
            error = exc
            temp.unlink(missing_ok=True)
            if attempt < 3:
                time.sleep(2**attempt)
    raise RuntimeError(f"Failed to download or validate {relative}: {error}") from error


def download(table: str, files: list[dict], revision: str, root: Path) -> list[Path]:
    destination = root / "raw" / table
    destination.mkdir(parents=True, exist_ok=True)
    manifest_path = root / "manifests" / f"{table}.jsonl"
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    entries = {}
    if manifest_path.exists():
        for line in manifest_path.read_text().splitlines():
            if line.strip():
                record = json.loads(line)
                entries[record["path"]] = record
    pending = []
    for item in files:
        relative = item["path"]
        target = destination / Path(relative).name
        old = entries.get(relative, {})
        if _matches_manifest(target, old, revision, item.get("size"), _source_sha256(item)):
            continue
        pending.append((item, target))
    pending_bytes = sum(item.get("size", 0) for item, _ in pending)
    parallelism = min(DOWNLOAD_WORKERS, len(pending))
    temporary_bytes = sum(sorted((item.get("size", 0) for item, _ in pending), reverse=True)[:parallelism])
    required_free = pending_bytes + temporary_bytes
    if shutil.disk_usage(root).free < required_free:
        raise RuntimeError(
            f"Not enough free space to download {len(pending)} files; "
            f"need about {required_free:,} bytes including concurrent temporary files"
        )
    if pending:
        manifest_temp = manifest_path.with_suffix(".jsonl.part")
        with ThreadPoolExecutor(max_workers=parallelism, thread_name_prefix="hip4-download") as pool:
            futures = {
                pool.submit(_download_one, item, revision, target): item
                for item, target in pending
            }
            failures = []
            for future in as_completed(futures):
                item = futures[future]
                try:
                    entries[item["path"]] = future.result()
                except Exception as exc:  # noqa: BLE001 — record download failures and keep completed files resumable.
                    failures.append(str(exc))
                    continue
                manifest_temp.write_text(
                    "".join(json.dumps(entries[key], sort_keys=True) + "\n" for key in sorted(entries))
                )
                manifest_temp.replace(manifest_path)
                print(f"Downloaded {item['path']} ({item.get('size', 0) / 1e6:.1f} MB)")
            if failures:
                raise RuntimeError("Some source files could not be downloaded: " + "; ".join(failures))
    return [destination / Path(item["path"]).name for item in files]


def inspect(paths: list[Path]) -> dict:
    if not paths:
        return {"files": 0, "schema": {}, "rows": 0}
    lazy = pl.scan_parquet([str(path) for path in paths])
    schema = {name: str(dtype) for name, dtype in lazy.collect_schema().items()}
    return {"files": len(paths), "schema": schema, "rows": lazy.select(pl.len()).collect().item()}

