# 02: `--output` and `--tz` flags

**What to build:** Two additional flags on the CLI. `--tz <hours>` sets the UTC offset applied to formatted Record times (default 8 when neither flag nor `TIMEZONE_OFFSET_HOURS` env var is set). `--output <file>` writes the complete NDJSON stream — meta line and all record lines — to the named file after buffering, in addition to stdout. Both flags work with `--file` (Ticket 01) and cloud fetch (Ticket 03) paths equally.

**Blocked by:** 01 — Scaffold, `--file` path, and core NDJSON contract

**Status:** ready-for-agent

- [ ] `--tz 0` causes record times to be formatted in UTC
- [ ] `--tz 8` (default) causes record times to be formatted as UTC+8
- [ ] Omitting `--tz` with no env var defaults to UTC+8
- [ ] `--output <file>` writes the same NDJSON content as stdout to the named file
- [ ] The output file is written completely (not truncated on early exit)
- [ ] Tests assert the tz-offset effect on at least one formatted time value
- [ ] Tests assert that output file contents match the stdout stream
