# 04: `--times-only` mode

**What to build:** When `--times-only` is passed, the CLI spawns the query script in times-only mode, reads the receive-times result, emits a single meta line (`{"type":"meta","sn":"...","vin_sn":"...","receiveTimes":[...sorted epoch seconds...]}`), and exits with no record lines. This mode requires `--sn` and/or `--vin`; using it with `--file` is an error (emit JSON on stderr, exit non-zero).

**Blocked by:** 03 — Cloud fetch path

**Status:** resolved

- [x] `--times-only` with `--sn` emits exactly one meta line containing `type`, `sn`, `vin_sn`, and `receiveTimes`
- [x] `receiveTimes` is a sorted array of epoch-second numbers
- [x] No record lines are emitted
- [x] `--times-only` with `--file` emits JSON error on stderr and exits non-zero
- [x] Subprocess failure in times-only mode emits JSON error on stderr and exits non-zero
- [x] Tests assert meta-line shape, absence of record lines, and the `--file` error path

## Comments

- Implemented on branch `feat/lp-cli` in commit `529028d` (code review fixes in `b6fcc2a`). All acceptance criteria verified via `npm test` (136/136 passing).
