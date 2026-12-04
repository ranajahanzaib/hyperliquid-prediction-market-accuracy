# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Methodology 0.2.0

### Changed

- Use Wilson score intervals consistently for reliability bins.
- Omit exactly 50% forecasts from directional scores and publish directional coverage.
- Label bootstrap uncertainty as outcome-level, not event-clustered.

### Added

- Matched-cohort horizon comparisons over user-selected horizons.
- Checksum-validated resumable downloads with bounded parallelism and dynamic full-inventory date bounds.
- JSON, CSV, Parquet, SVG, PNG, and research-configuration exports with provenance.
