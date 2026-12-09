# 01: Scaffold, `--file` path, and core NDJSON contract

**What to build:** A new `cli.js` entry point and an `npm run lp` script alias. The CLI reads a local raw log file (`--file raw_<SN>.txt|.log`), loads the Dictionary at startup, runs the content through the existing parse and format pipeline, and emits NDJSON on stdout: a meta line first (`{"type":"meta","sn":"...","recordCount":N}`), then one record line per Record (`{"type":"record","time":"...","eventId":N,"source":"...","message":"..."}`). The SN is validated from the filename via the existing SN validator; `--sn` overrides for non-conforming filenames. Errors (bad SN, missing or unreadable file) emit JSON on stderr and exit non-zero. An empty but successful parse emits a meta line with `recordCount: 0` and no record lines. The CLI's core behavior is exposed as a `runLp(args, io)` function with subprocess spawner, stdout/stderr writers, and file-write injected so tests can drive it without real I/O. `tests/cli.test.js` covers: happy path with records, empty parse, bad SN, missing file, and meta-line shape.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `npm run lp -- --file raw_<SN>.txt` emits a valid NDJSON stream (meta line then records)
- [ ] Meta line carries `type: "meta"`, `sn`, and `recordCount`
- [ ] Each record line carries `type: "record"`, `time`, `eventId`, `source`, `message`
- [ ] SN is extracted from the filename; `--sn` overrides
- [ ] Invalid SN emits JSON error on stderr and exits non-zero
- [ ] Missing or unreadable file emits JSON error on stderr and exits non-zero
- [ ] Empty parse emits meta with `recordCount: 0` and no record lines
- [ ] `runLp(args, io)` accepts injected subprocess spawner, stdout/stderr writers, and file-write
- [ ] `tests/cli.test.js` exists and covers the above paths using `node:test`
