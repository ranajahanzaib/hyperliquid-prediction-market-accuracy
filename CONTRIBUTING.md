# Contributing

Bug reports, research-methodology questions, documentation improvements, and code contributions are welcome.

## Before opening a pull request

1. Search existing issues to avoid duplicating a report or proposal.
2. For substantial changes, open an issue to discuss the scope and research implications.
3. Create a focused branch and keep changes limited to the proposed work.
4. Add or update tests for behavior changes. Do not commit downloaded datasets, local warehouse files, credentials, or personal data.
5. Run the relevant checks:

   ```sh
   make test
   make build
   ```

6. Update documentation when commands, data interpretation, limitations, or user-facing behavior change.
7. Open a pull request with a concise summary, the reason for the change, and the checks you ran. Describe any checks that could not be run.

## Research and data changes

Keep source provenance, settlement evidence, and forecast cutoffs auditable. Do not promote an outcome to verified without the documented payout checks. Keep unavailable metadata and undefined statistics explicit; do not replace missing values with estimates or synthetic observations.

Use clear commit and pull request titles. Include no credentials, API keys, or private data in issues, logs, screenshots, commits, or pull requests.

## Community standards

Participation is covered by the [Code of Conduct](CODE_OF_CONDUCT.md). To report a security issue, follow the [Security Policy](.github/SECURITY.md).
