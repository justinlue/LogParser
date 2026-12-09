# lp CLI: SN log retrieval and agent-ready NDJSON output

Status: resolved

## Problem Statement

Analyzing a vehicle device's logs currently requires either the Express web UI (human-only, browser-based) or hand-assembling `query.py` + CSV conversion + the Node parse pipeline by hand. An AI agent asked to investigate a device — "why did NSBB22100D59F7B go offline last Tuesday?" — has no machine-native way to pull that device's logs, and the JSON shape the server returns is a single array aimed at the browser table, not at a streaming consumer.

## Solution

A standalone Node CLI, run as `npm run lp -- --sn <SN> ...`, that retrieves logs for a device from the Cloud Providers (or reads a local raw log file), runs them through the existing parse pipeline, and emits an agent-friendly NDJSON stream on stdout: a meta line first (SN, record count, VIN-mismatch warning, or receive times in times-only mode), then one record per line. The CLI is a pure data layer — it never calls an LLM; the analyzing agent is the caller.

## User Stories

1. As an AI agent operator, I want a single command that takes an SN and returns that device's parsed logs as NDJSON on stdout, so that I can pipe them into an agent session without any browser interaction.
2. As an AI agent, I want the first line of output to be a meta record carrying the SN and total record count, so that I can confirm the fetch succeeded and size my analysis before consuming records.
3. As an AI agent, I want each subsequent line to be one self-describing record (`type`, `time`, `eventId`, `source`, `message`), so that I can stream records one at a time without buffering the whole dataset.
4. As a support engineer, I want a VIN-mismatch warning surfaced in the meta line, so that I catch a wrong SN/VIN pair before analyzing stale logs.
5. As a support engineer, I want `--vin <VIN>` alone to resolve to the device's SN, so that I can query from a vehicle identifier when the SN is unknown.
6. As a support engineer, I want `--start` and `--end` (YYYY-MM-DD) to bound the fetch, so that I can analyze a specific incident window instead of the full history.
7. As a support engineer, I want to omit the date range and get the default window, so that quick queries need no extra typing.
8. As an AI agent operator, I want `--source aliyun|tencent|both` to select the Cloud Provider (default `both`), so that I can work around one provider being unavailable.
9. As an AI agent, I want `--times-only` to return just the device's receive times in the meta line, so that I can check a device's online activity without fetching full logs.
10. As a developer, I want `--file <path>` to parse a local raw log file instead of querying the cloud, so that I can replay and debug offline.
11. As a developer, I want the SN inferred from the `raw_<SN>` filename when using `--file`, so that the naming convention is enforced for free.
12. As a developer, I want `--sn` to override the filename-derived SN for `--file`, so that ad-hoc files with nonstandard names still work.
13. As a user in a non-UTC timezone, I want `--tz <hours>` to shift formatted record times (default 8), so that times match the timezone I reason in.
14. As an AI agent operator, I want `--output <file>` to write the same NDJSON stream to a file, so that a dataset can be attached to a ticket or re-analyzed later.
15. As an AI agent, I want errors emitted as JSON on stderr with a non-zero exit code, so that I can programmatically distinguish fetch failure from an empty log set.
16. As an AI agent, I want an empty (but successful) fetch to produce a meta line with `recordCount: 0` and no records, so that "no logs in window" is distinct from failure.
17. As a script author, I want to filter the stream myself with standard tools (`jq 'select(.eventId==3025)'`), so that the CLI stays minimal and filtering stays my choice.
18. As a developer on this repo, I want the CLI to import the existing parse, format, SN-validation, and query-argument modules, so that the CLI and web UI never diverge in parsing behavior.
19. As a user of both the web UI and the CLI, I want a cloud fetch to write the same Download Cache files the server writes, so that fetched raw data is inspectable in one place regardless of entry point.
20. As an AI agent, I want the meta line in times-only mode to carry the sorted receive times, so that I can build an online/offline timeline from a single call.

## Implementation Decisions

- The CLI is a standalone Node entry script, invoked via a new `lp` npm script alias. No global install, no new dependencies.
- Runtime is Node (ESM), importing the existing pipeline: SN validation, raw-text parsing, dictionary loading, record formatting, and the query-argument builder. Cloud retrieval stays in the existing Python script, spawned as a subprocess (ADR-0002).
- Output contract (ADR-0001): NDJSON on stdout, meta line first, then one record line per Record; every line carries a `type` discriminator (`meta` or `record`); errors are JSON on stderr with non-zero exit. The CLI buffers all records before emitting so `recordCount` is exact and `--output` writes completely.
- Identification: `--sn` and/or `--vin`, pass-through semantics identical to the Python query script, including VIN resolution and the mismatch warning.
- Date range: `--start`/`--end` pass through unchanged; omitted flags mean the default window.
- Cloud Provider selection: `--source` pass-through, default `both`.
- Local input: `--file` reads a raw log file; SN from the filename via the existing SN validator, `--sn` overrides.
- Timezone: `--tz <hours>` sets the formatter's UTC offset; default 8 when neither flag nor env var is given.
- Times-only mode: emits a single meta line with the sorted receive times and exits.
- No event filtering, aggregation, or LLM calls inside the CLI — those belong to the caller.
- The dictionary (`event_trace.csv`) is loaded at CLI start, same as server startup.

## Testing Decisions

- Good tests assert only on externally visible behavior: the emitted NDJSON lines, the stderr JSON, and the exit code. They do not assert on internals like intermediate buffers or module call counts.
- One new seam: a `runLp(args, io)` core function where the subprocess spawner, stdout/stderr writers, and file-writes are injected — mirroring the storage-injection pattern already used by the frontend shortcuts module. The `cli.js` entry wires real I/O to it.
- Tests inject a fake query subprocess that returns canned query-script outcomes (saved-path JSON, inline fallback, error JSON), then assert on the full NDJSON output.
- Prior art: `routes.test.js` (end-to-end pipeline without Express), `remoteQuery.test.js` (argument construction), `browser.test.js` (per-platform command construction), `downloads.test.js` (filesystem behavior with temp dirs).
- Coverage: cloud happy path with records; `--file` path (conforming and non-conforming filenames); `--times-only`; error paths (bad SN, subprocess failure, missing file); meta-line shape including `recordCount: 0` empty case and VIN-mismatch warning; `--tz` effect on formatted times; `--output` file contents matching stdout.

## Out of Scope

- Any LLM invocation or built-in "analysis" beyond formatting — the agent is the caller.
- Event filtering, search, or highlighting flags (the web UI already has these; agents filter the stream).
- Changes to the web UI, server routes, or the Python query script.
- Global/npm-package installation of the CLI.
- Streaming (unbuffered) output for very large datasets; revisit if a real dataset outgrows memory.
- Multi-device/batch queries: one SN (or one VIN) per invocation.

## Further Notes

- Domain vocabulary follows `GLOSSARY.md` (Record, Subsystem, Cloud Provider, Receive Time, Download Cache). The code-level `source` field on a Record means Subsystem; the `--source` flag means Cloud Provider.
- Decisions and rationale are recorded in `docs/adr/0001-ndjson-meta-first-output.md` and `docs/adr/0002-query-py-subprocess.md`.
- Implementation should proceed via the repo's issue-tracker workflow: split this spec into numbered issues under this feature directory.

## Comments

- All 4 tickets (`01`–`04`) implemented, reviewed, and resolved on integration branch `feat/lp-cli` (latest code commit `b6fcc2a`, 136/136 tests passing).
