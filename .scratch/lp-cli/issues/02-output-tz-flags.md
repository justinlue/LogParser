# 02: `--output` and `--tz` flags

**What to build:** Two additional flags on the CLI. `--tz <hours>` sets the UTC offset applied to formatted Record times (default 8 when neither flag nor `TIMEZONE_OFFSET_HOURS` env var is set). `--output <file>` writes the complete NDJSON stream — meta line and all record lines — to the named file after buffering, in addition to stdout. Both flags work with `--file` (Ticket 01) and cloud fetch (Ticket 03) paths equally.

**Blocked by:** 01 — Scaffold, `--file` path, and core NDJSON contract

**Status:** resolved

- [x] `--tz 0` causes record times to be formatted in UTC
- [x] `--tz 8` (default) causes record times to be formatted as UTC+8
- [x] Omitting `--tz` with no env var defaults to UTC+8
- [x] `--output <file>` writes the same NDJSON content as stdout to the named file
- [x] The output file is written completely (not truncated on early exit)
- [x] Tests assert the tz-offset effect on at least one formatted time value
- [x] Tests assert that output file contents match the stdout stream

## Comments

- Implemented on branch `feat/lp-cli` in commit `e7b9bb5` (code review cleanups in `4d137f7`). All acceptance criteria verified via `npm test` (114/114 passing).
