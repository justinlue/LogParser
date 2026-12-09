# NDJSON meta-first output for the CLI

The `lp` CLI emits newline-delimited JSON on stdout: a `{"type":"meta", ...}` line first (SN, record count, VIN-mismatch warning, receive times in times-only mode), then one `{"type":"record", ...}` line per Record. We chose NDJSON over a single JSON array so consuming AI agents and `jq` pipelines can stream without buffering, and the meta line first so identity and warnings precede the data. Errors go to stderr as JSON with a non-zero exit. This contract is consumed by external agent integrations and is costly to change after adoption.
