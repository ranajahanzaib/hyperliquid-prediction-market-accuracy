PYTHON ?= uv run hip4-research
SAMPLE_START ?= 2026-05-01
SAMPLE_END ?= 2026-06-01
DATA_DIR ?= data

.PHONY: setup data-inspect data-sample data-full ingest normalize settlements forecasts analytics recalibrate validate dev test build benchmark

setup:
	uv sync
	cd apps/web && corepack pnpm install --frozen-lockfile

data-inspect:
	$(PYTHON) discover

data-sample:
	$(PYTHON) sample --start $(SAMPLE_START) --end $(SAMPLE_END) --data-dir $(DATA_DIR)

data-full:
	$(PYTHON) full --data-dir $(DATA_DIR)

ingest: data-sample

normalize:
	$(PYTHON) normalize --data-dir $(DATA_DIR)

settlements:
	$(PYTHON) settlements --data-dir $(DATA_DIR)

forecasts:
	$(PYTHON) forecasts --data-dir $(DATA_DIR)

analytics:
	$(PYTHON) analytics --data-dir $(DATA_DIR)

recalibrate:
	$(PYTHON) recalibrate --data-dir $(DATA_DIR)

validate:
	$(PYTHON) validate --data-dir $(DATA_DIR)

dev:
	docker compose up --build

test:
	uv run pytest
	cd crates/api && cargo test --locked
	cd apps/web && corepack pnpm typecheck && corepack pnpm lint

build:
	cd crates/api && cargo build --locked --release
	cd apps/web && corepack pnpm build

benchmark:
	uv run python scripts/benchmark.py --data-dir $(DATA_DIR)
