# 03: Cloud fetch path

**What to build:** `--sn <SN>` and/or `--vin <VIN>` trigger a cloud log fetch by spawning the existing Python query script via the injected subprocess spawner, reading the resulting Download Cache, and running the records through the same parse and format pipeline established in Ticket 01. `--start <YYYY-MM-DD>`, `--end <YYYY-MM-DD>`, and `--source aliyun|tencent|both` pass through to the query script unchanged; omitting them uses the script's default window and both providers. When both `--sn` and `--vin` are provided and the VIN resolves to a different SN, the meta line carries a `warning` field with the mismatch message. Subprocess failure (non-zero exit or error JSON from the script) emits JSON on stderr and exits non-zero. The Download Cache written by the query script is the sole source for the parse step — no additional network calls in the CLI.

**Blocked by:** 01 — Scaffold, `--file` path, and core NDJSON contract

**Status:** resolved

- [x] `--sn <SN>` fetches logs from the cloud and emits the standard NDJSON stream
- [x] `--vin <VIN>` alone resolves to an SN and fetches logs
- [x] `--start` and `--end` are forwarded to the query script
- [x] `--source` is forwarded to the query script; default is `both`
- [x] VIN-mismatch warning appears in the meta line when SN and resolved VIN SN differ
- [x] Subprocess failure emits JSON error on stderr and exits non-zero
- [x] Tests use a fake subprocess returning canned query-script outcomes (saved-path, inline fallback, error)
- [x] Tests assert the VIN-mismatch warning path
- [x] Tests assert subprocess failure produces the correct stderr output and exit code

## Comments

- Implemented on branch `feat/lp-cli` in commit `da44c7e` (code review fixes in `b6fcc2a`). All acceptance criteria verified via `npm test` (136/136 passing).
