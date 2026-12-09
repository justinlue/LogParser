import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLp } from '../cli.js';

const CLI_PATH = fileURLToPath(new URL('../cli.js', import.meta.url));

const DICT = new Map([
  [2004, { paramCount: 1, paramType: 'INT32', description: 'Ble send pkt len: %d to mcu' }],
  [2075, { paramCount: 0, paramType: 'NONE', description: 'celluar network working' }],
]);

const SAMPLE_RAW = 'FG_log_0\n"1777815062 6 2004 2 1 128\n1777815382 1 2075 0 0\n"';

function makeTestIo(overrides = {}) {
  let out = '';
  let err = '';
  const io = {
    stdout: chunk => { out += chunk; },
    stderr: chunk => { err += chunk; },
    readFile: () => SAMPLE_RAW,
    writeFile: () => {},
    saveConvertedCsv: () => {},
    spawn: () => { throw new Error('unexpected spawn'); },
    dictionary: DICT,
    env: {},
    ...overrides,
  };
  return {
    io,
    stdout: () => out,
    stderr: () => err,
  };
}

function parseNdjson(text) {
  assert.ok(text.endsWith('\n'), 'NDJSON output should end with a newline');
  const trimmed = text.trim();
  if (trimmed === '') return [];
  return trimmed.split('\n').map(line => JSON.parse(line));
}

function assertJsonError(code, stdout, stderr, pattern) {
  assert.equal(code, 1);
  assert.equal(stdout, '');
  assert.ok(stderr.endsWith('\n'), 'stderr should end with a newline');
  const lines = stderr.trim().split('\n');
  assert.equal(lines.length, 1, 'stderr should contain a single JSON error line');
  const errObj = JSON.parse(lines[0]);
  assert.equal(typeof errObj.error, 'string');
  assert.ok(errObj.error.length > 0);
  if (pattern) {
    assert.match(errObj.error, pattern);
  }
  return errObj;
}

test('runLp --file emits NDJSON with meta line first then record lines', () => {
  const { io, stdout, stderr } = makeTestIo();
  const code = runLp(['--file', 'raw_NSB023567819006.txt'], io);

  assert.equal(code, 0);
  assert.equal(stderr(), '');

  const lines = parseNdjson(stdout());
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[0], {
    type: 'meta',
    sn: 'NSB023567819006',
    recordCount: 2,
  });
  assert.deepEqual(lines[1], {
    type: 'record',
    time: '2026-05-03 21:31:02',
    eventId: 2004,
    source: 'LTE',
    message: 'Ble send pkt len: 128 to mcu',
  });
  assert.deepEqual(lines[2], {
    type: 'record',
    time: '2026-05-03 21:36:22',
    eventId: 2075,
    source: 'BLE',
    message: 'celluar network working',
  });
});

test('runLp --file extracts SN from basename when given a path with directories', () => {
  let readPath;
  const { io, stdout, stderr } = makeTestIo({
    readFile: p => {
      readPath = p;
      return SAMPLE_RAW;
    },
  });

  const code = runLp(['--file', 'downloads/sub/raw_NSB023567819006.log'], io);
  assert.equal(code, 0);
  assert.equal(stderr(), '');
  assert.equal(readPath, 'downloads/sub/raw_NSB023567819006.log');
  const [meta] = parseNdjson(stdout());
  assert.deepEqual(meta, {
    type: 'meta',
    sn: 'NSB023567819006',
    recordCount: 2,
  });
});

test('runLp --sn overrides filename-derived SN for non-conforming filenames', () => {
  const { io, stdout, stderr } = makeTestIo();
  const code = runLp(['--file', 'adhoc_dump.txt', '--sn', 'NSBB22100D59F7B'], io);

  assert.equal(code, 0);
  assert.equal(stderr(), '');
  const [meta] = parseNdjson(stdout());
  assert.deepEqual(meta, {
    type: 'meta',
    sn: 'NSBB22100D59F7B',
    recordCount: 2,
  });
});

test('runLp emits JSON error on stderr and exits non-zero for non-conforming filename without --sn', () => {
  const { io, stdout, stderr } = makeTestIo();
  const code = runLp(['--file', 'badname.txt'], io);

  assertJsonError(code, stdout(), stderr(), /filename must match/);
});

test('runLp emits JSON error on stderr and exits non-zero for invalid --sn override', () => {
  const { io, stdout, stderr } = makeTestIo();
  const code = runLp(['--file', 'adhoc_dump.txt', '--sn', 'TOO_SHORT'], io);

  assertJsonError(code, stdout(), stderr());
});

test('runLp emits JSON error on stderr and exits non-zero when --file is missing', () => {
  const { io, stdout, stderr } = makeTestIo();
  const code = runLp([], io);

  assertJsonError(code, stdout(), stderr(), /--file/);
});

test('runLp emits JSON error on stderr and exits non-zero when file is missing or unreadable', () => {
  const { io, stdout, stderr } = makeTestIo({
    readFile: p => {
      const err = new Error(`ENOENT: no such file or directory, open '${p}'`);
      err.code = 'ENOENT';
      throw err;
    },
  });
  const code = runLp(['--file', 'raw_NSB023567819006.txt'], io);

  assertJsonError(code, stdout(), stderr(), /ENOENT/);
});

test('runLp emits JSON error on stderr and exits non-zero when file cannot be read (EACCES)', () => {
  const { io, stdout, stderr } = makeTestIo({
    readFile: p => {
      const err = new Error(`EACCES: permission denied, open '${p}'`);
      err.code = 'EACCES';
      throw err;
    },
  });
  const code = runLp(['--file', 'raw_NSB023567819006.txt'], io);

  assertJsonError(code, stdout(), stderr(), /EACCES/);
});

test('runLp emits meta line with recordCount 0 and no record lines on empty parse', () => {
  const { io, stdout, stderr } = makeTestIo({
    readFile: () => 'FG_log_0\n""\n',
  });
  const code = runLp(['--file', 'raw_NSB023567819006.txt'], io);

  assert.equal(code, 0);
  assert.equal(stderr(), '');
  const lines = parseNdjson(stdout());
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0], {
    type: 'meta',
    sn: 'NSB023567819006',
    recordCount: 0,
  });
});

test('runLp loads default Dictionary from event_trace.csv and reads real file when readFile/dictionary are not injected', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'logparse-cli-'));
  const filePath = path.join(tmpDir, 'raw_NSB023567819006.txt');
  try {
    fs.writeFileSync(filePath, SAMPLE_RAW, 'utf8');
    let out = '';
    let err = '';
    const code = runLp(['--file', filePath], {
      stdout: chunk => { out += chunk; },
      stderr: chunk => { err += chunk; },
      writeFile: () => {},
      spawn: () => { throw new Error('unexpected spawn'); },
    });

    assert.equal(code, 0);
    assert.equal(err, '');
    const lines = parseNdjson(out);
    assert.equal(lines.length, 3);
    assert.deepEqual(lines[0], {
      type: 'meta',
      sn: 'NSB023567819006',
      recordCount: 2,
    });
    assert.equal(lines[1].type, 'record');
    assert.equal(lines[1].eventId, 2004);
    assert.equal(lines[1].source, 'LTE');
    assert.equal(typeof lines[1].time, 'string');
    assert.ok(!lines[1].message.startsWith('[unknown event'), `expected dictionary message, got: ${lines[1].message}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('cli.js runs as a standalone entry point and emits NDJSON on stdout', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'logparse-cli-bin-'));
  const filePath = path.join(tmpDir, 'raw_NSB023567819006.txt');
  try {
    fs.writeFileSync(filePath, SAMPLE_RAW, 'utf8');
    const stdout = execFileSync(process.execPath, [CLI_PATH, '--file', filePath], {
      encoding: 'utf8',
    });
    const lines = parseNdjson(stdout);
    assert.equal(lines.length, 3);
    assert.deepEqual(lines[0], {
      type: 'meta',
      sn: 'NSB023567819006',
      recordCount: 2,
    });
    assert.equal(lines[1].type, 'record');
    assert.equal(lines[1].eventId, 2004);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runLp --tz 0 formats record times in UTC and --tz 8 formats in UTC+8', () => {
  const utc = makeTestIo();
  const utcCode = runLp(['--file', 'raw_NSB023567819006.txt', '--tz', '0'], utc.io);

  assert.equal(utcCode, 0);
  assert.equal(utc.stderr(), '');
  const utcLines = parseNdjson(utc.stdout());
  assert.equal(utcLines[1].time, '2026-05-03 13:31:02');
  assert.equal(utcLines[2].time, '2026-05-03 13:36:22');

  const utcPlus8 = makeTestIo();
  const utcPlus8Code = runLp(['--file', 'raw_NSB023567819006.txt', '--tz', '8'], utcPlus8.io);

  assert.equal(utcPlus8Code, 0);
  assert.equal(utcPlus8.stderr(), '');
  const utcPlus8Lines = parseNdjson(utcPlus8.stdout());
  assert.equal(utcPlus8Lines[1].time, '2026-05-03 21:31:02');
  assert.equal(utcPlus8Lines[2].time, '2026-05-03 21:36:22');
});

test('runLp omitting --tz with no TIMEZONE_OFFSET_HOURS defaults to UTC+8 without leaking prior --tz', () => {
  const utc = makeTestIo();
  assert.equal(runLp(['--file', 'raw_NSB023567819006.txt', '--tz', '0'], utc.io), 0);

  const defaulted = makeTestIo({ env: {} });
  const code = runLp(['--file', 'raw_NSB023567819006.txt'], defaulted.io);

  assert.equal(code, 0);
  assert.equal(defaulted.stderr(), '');
  const lines = parseNdjson(defaulted.stdout());
  assert.equal(lines[1].time, '2026-05-03 21:31:02');
});

test('runLp falls back to TIMEZONE_OFFSET_HOURS env var when --tz is omitted and lets --tz override it', () => {
  const fromEnv = makeTestIo({ env: { TIMEZONE_OFFSET_HOURS: '0' } });
  const envCode = runLp(['--file', 'raw_NSB023567819006.txt'], fromEnv.io);
  assert.equal(envCode, 0);
  assert.equal(fromEnv.stderr(), '');
  const envLines = parseNdjson(fromEnv.stdout());
  assert.equal(envLines[1].time, '2026-05-03 13:31:02');

  const flagWins = makeTestIo({ env: { TIMEZONE_OFFSET_HOURS: '0' } });
  const flagCode = runLp(['--file', 'raw_NSB023567819006.txt', '--tz', '2'], flagWins.io);
  assert.equal(flagCode, 0);
  assert.equal(flagWins.stderr(), '');
  const flagLines = parseNdjson(flagWins.stdout());
  assert.equal(flagLines[1].time, '2026-05-03 15:31:02');

  const invalidEnv = makeTestIo({ env: { TIMEZONE_OFFSET_HOURS: 'not-a-number' } });
  const invalidEnvCode = runLp(['--file', 'raw_NSB023567819006.txt'], invalidEnv.io);
  assert.equal(invalidEnvCode, 0);
  const invalidEnvLines = parseNdjson(invalidEnv.stdout());
  assert.equal(invalidEnvLines[1].time, '2026-05-03 21:31:02');
});

test('runLp supports negative --tz values in both space-separated and equals forms', () => {
  const spaced = makeTestIo();
  const spacedCode = runLp(['--file', 'raw_NSB023567819006.txt', '--tz', '-5'], spaced.io);
  assert.equal(spacedCode, 0);
  assert.equal(spaced.stderr(), '');
  const spacedLines = parseNdjson(spaced.stdout());
  assert.equal(spacedLines[1].time, '2026-05-03 08:31:02');

  const equalsForm = makeTestIo();
  const equalsCode = runLp(['--file', 'raw_NSB023567819006.txt', '--tz=-5'], equalsForm.io);
  assert.equal(equalsCode, 0);
  assert.equal(equalsForm.stderr(), '');
  const equalsLines = parseNdjson(equalsForm.stdout());
  assert.equal(equalsLines[1].time, '2026-05-03 08:31:02');
});

test('runLp emits JSON error on stderr and exits non-zero for invalid --tz values', () => {
  for (const bad of ['abc', '', '   ', 'Infinity']) {
    const { io, stdout, stderr } = makeTestIo();
    const code = runLp(['--file', 'raw_NSB023567819006.txt', '--tz', bad], io);
    assertJsonError(code, stdout(), stderr(), /--tz/);
  }
});

test('runLp --output writes the exact same complete NDJSON stream as stdout to the named file', () => {
  const writes = [];
  const { io, stdout, stderr } = makeTestIo({
    writeFile: (filePath, data) => {
      writes.push({ filePath, data });
    },
  });

  const code = runLp(['--file', 'raw_NSB023567819006.txt', '--tz', '0', '--output', 'out/result.ndjson'], io);

  assert.equal(code, 0);
  assert.equal(stderr(), '');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].filePath, 'out/result.ndjson');
  assert.equal(writes[0].data, stdout());

  const lines = parseNdjson(writes[0].data);
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[0], { type: 'meta', sn: 'NSB023567819006', recordCount: 2 });
  assert.equal(lines[1].time, '2026-05-03 13:31:02');
});

test('runLp --output emits JSON error on stderr and nothing on stdout when writing fails or path is empty', () => {
  const failWrite = makeTestIo({
    writeFile: p => {
      const err = new Error(`EACCES: permission denied, open '${p}'`);
      err.code = 'EACCES';
      throw err;
    },
  });
  const failCode = runLp(['--file', 'raw_NSB023567819006.txt', '--output', '/readonly/out.ndjson'], failWrite.io);
  assertJsonError(failCode, failWrite.stdout(), failWrite.stderr(), /EACCES/);

  let writeCalled = false;
  const emptyPath = makeTestIo({
    writeFile: () => { writeCalled = true; },
  });
  const emptyCode = runLp(['--file', 'raw_NSB023567819006.txt', '--output', ''], emptyPath.io);
  assertJsonError(emptyCode, emptyPath.stdout(), emptyPath.stderr(), /--output/);
  assert.equal(writeCalled, false);
});

test('cli.js --output writes complete NDJSON file on disk matching stdout with --tz applied', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'logparse-cli-out-'));
  const filePath = path.join(tmpDir, 'raw_NSB023567819006.txt');
  const outPath = path.join(tmpDir, 'result.ndjson');
  try {
    fs.writeFileSync(filePath, SAMPLE_RAW, 'utf8');
    const stdout = execFileSync(
      process.execPath,
      [CLI_PATH, '--file', filePath, '--tz', '0', '--output', outPath],
      { encoding: 'utf8' }
    );
    const written = fs.readFileSync(outPath, 'utf8');
    assert.equal(written, stdout);
    const lines = parseNdjson(written);
    assert.equal(lines.length, 3);
    assert.deepEqual(lines[0], { type: 'meta', sn: 'NSB023567819006', recordCount: 2 });
    assert.equal(lines[1].time, '2026-05-03 13:31:02');
    assert.equal(lines[2].time, '2026-05-03 13:36:22');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runLp --sn fetches logs via subprocess from saved Download Cache JSON and emits NDJSON', () => {
  const spawnCalls = [];
  const savedCsvCalls = [];
  const cachePath = '/cache/downloads/raw_NSBB22100D59F7B.json';
  const cacheJson = JSON.stringify({
    datas: [
      {
        FG_log_0: '1777815062 6 2004 2 1 128\n1777815382 1 2075 0 0',
        __source__: '',
        '__tag__:sn': 'NSBB22100D59F7B',
        '__tag__:__receive_time__': '1777815400',
      },
    ],
    count: 1,
    total_size: 123,
    sn: 'NSBB22100D59F7B',
  });

  const { io, stdout, stderr } = makeTestIo({
    spawn: (cmd, args, opts) => {
      spawnCalls.push({ cmd, args, opts });
      return JSON.stringify({ saved: cachePath, sn: 'NSBB22100D59F7B', vin_sn: null }) + '\n';
    },
    readFile: filePath => {
      assert.equal(filePath, cachePath);
      return cacheJson;
    },
    saveConvertedCsv: (sn, csvText) => {
      savedCsvCalls.push({ sn, csvText });
    },
  });

  const code = runLp(['--sn', 'NSBB22100D59F7B'], io);

  assert.equal(code, 0);
  assert.equal(stderr(), '');
  assert.equal(spawnCalls.length, 1);
  assert.deepEqual(spawnCalls[0].args, ['query.py', '--sn', 'NSBB22100D59F7B', '--source', 'both']);
  assert.deepEqual(spawnCalls[0].opts.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(savedCsvCalls.length, 1);
  assert.equal(savedCsvCalls[0].sn, 'NSBB22100D59F7B');
  assert.ok(savedCsvCalls[0].csvText.startsWith('FG_log_0,'));

  const lines = parseNdjson(stdout());
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[0], {
    type: 'meta',
    sn: 'NSBB22100D59F7B',
    recordCount: 2,
  });
  assert.deepEqual(lines[1], {
    type: 'record',
    time: '2026-05-03 21:31:02',
    eventId: 2004,
    source: 'LTE',
    message: 'Ble send pkt len: 128 to mcu',
  });
  assert.deepEqual(lines[2], {
    type: 'record',
    time: '2026-05-03 21:36:22',
    eventId: 2075,
    source: 'BLE',
    message: 'celluar network working',
  });
});

test('runLp routes Download Cache converted CSV write through injected io.writeFile when io.saveConvertedCsv is not supplied', () => {
  const sn = 'NSBTESTWRITE001';
  const downloadsDir = fileURLToPath(new URL('../downloads', import.meta.url));
  const expectedCsvPath = path.join(downloadsDir, `raw_${sn}_converted.csv`);
  const cachePath = `/cache/downloads/raw_${sn}.json`;
  const cacheJson = JSON.stringify({
    datas: [{ FG_log_0: '1777815062 6 2004 2 1 128' }],
    sn,
  });
  const writes = [];
  let out = '';
  let err = '';

  try {
    const code = runLp(['--sn', sn], {
      spawn: () => JSON.stringify({ saved: cachePath, sn, vin_sn: null }),
      readFile: filePath => {
        assert.equal(filePath, cachePath);
        return cacheJson;
      },
      writeFile: (filePath, data) => {
        writes.push({ filePath, data });
      },
      stdout: chunk => { out += chunk; },
      stderr: chunk => { err += chunk; },
      dictionary: DICT,
    });

    assert.equal(code, 0);
    assert.equal(err, '');
    assert.equal(writes.length, 1);
    assert.equal(writes[0].filePath, expectedCsvPath);
    assert.ok(writes[0].data.startsWith('FG_log_0,'));
    assert.ok(writes[0].data.includes('1777815062 6 2004 2 1 128'));
    assert.equal(fs.existsSync(expectedCsvPath), false);

    const lines = parseNdjson(out);
    assert.equal(lines.length, 2);
    assert.deepEqual(lines[0], { type: 'meta', sn, recordCount: 1 });
  } finally {
    if (fs.existsSync(expectedCsvPath)) {
      fs.rmSync(expectedCsvPath, { force: true });
    }
  }
});

test('runLp --vin alone resolves to an SN and fetches logs without warning', () => {
  const spawnCalls = [];
  const cachePath = '/cache/downloads/raw_NSBB22100D59F7B.json';
  const cacheJson = JSON.stringify({
    datas: [{ FG_log_0: '1777815062 6 2004 2 1 128' }],
    count: 1,
    total_size: 40,
    sn: 'NSBB22100D59F7B',
  });

  const { io, stdout, stderr } = makeTestIo({
    spawn: (cmd, args) => {
      spawnCalls.push({ cmd, args });
      return JSON.stringify({
        saved: cachePath,
        sn: 'NSBB22100D59F7B',
        vin_sn: 'NSBB22100D59F7B',
      }) + '\n';
    },
    readFile: filePath => {
      assert.equal(filePath, cachePath);
      return cacheJson;
    },
  });

  const code = runLp(['--vin', 'LSV2BDDG6SN016885'], io);

  assert.equal(code, 0);
  assert.equal(stderr(), '');
  assert.equal(spawnCalls.length, 1);
  assert.deepEqual(spawnCalls[0].args, ['query.py', '--vin', 'LSV2BDDG6SN016885', '--source', 'both']);

  const lines = parseNdjson(stdout());
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], {
    type: 'meta',
    sn: 'NSBB22100D59F7B',
    recordCount: 1,
  });
  assert.equal('warning' in lines[0], false);
  assert.equal(lines[1].eventId, 2004);
});

test('runLp forwards --start, --end, and --source to query.py and defaults --source to both', () => {
  const spawnCalls = [];
  const cachePath = '/cache/downloads/raw_NSBB22100D59F7B.json';
  const cacheJson = JSON.stringify({ datas: [], sn: 'NSBB22100D59F7B' });

  const { io, stdout, stderr } = makeTestIo({
    spawn: (cmd, args) => {
      spawnCalls.push(args);
      return JSON.stringify({ saved: cachePath, sn: 'NSBB22100D59F7B', vin_sn: null });
    },
    readFile: () => cacheJson,
  });

  const code = runLp(
    ['--sn', 'NSBB22100D59F7B', '--start', '2026-05-01', '--end', '2026-05-03', '--source', 'aliyun'],
    io
  );

  assert.equal(code, 0);
  assert.equal(stderr(), '');
  assert.deepEqual(spawnCalls[0], [
    'query.py',
    '--sn', 'NSBB22100D59F7B',
    '--start', '2026-05-01',
    '--end', '2026-05-03',
    '--source', 'aliyun',
  ]);
  const lines = parseNdjson(stdout());
  assert.deepEqual(lines, [{ type: 'meta', sn: 'NSBB22100D59F7B', recordCount: 0 }]);

  const tencent = makeTestIo({
    spawn: (cmd, args) => {
      spawnCalls.push(args);
      return JSON.stringify({ saved: cachePath, sn: 'NSBB22100D59F7B', vin_sn: null });
    },
    readFile: () => cacheJson,
  });
  assert.equal(runLp(['--sn', 'NSBB22100D59F7B', '--source', 'tencent'], tencent.io), 0);
  assert.deepEqual(spawnCalls[1], ['query.py', '--sn', 'NSBB22100D59F7B', '--source', 'tencent']);
});

test('runLp rejects invalid --source values without spawning subprocess', () => {
  let spawned = false;
  const { io, stdout, stderr } = makeTestIo({
    spawn: () => {
      spawned = true;
      return '{}';
    },
  });

  const code = runLp(['--sn', 'NSBB22100D59F7B', '--source', 'aws'], io);
  assertJsonError(code, stdout(), stderr(), /--source/);
  assert.equal(spawned, false);
});

test('runLp includes VIN-mismatch warning in meta line when SN and resolved VIN SN differ', () => {
  const spawnCalls = [];
  const cachePath = '/cache/downloads/raw_NSBB22100D59F7B.json';
  const cacheJson = JSON.stringify({
    datas: [{ FG_log_0: '1777815062 6 2004 2 1 128' }],
    sn: 'NSBB22100D59F7B',
  });

  const { io, stdout, stderr } = makeTestIo({
    spawn: (cmd, args) => {
      spawnCalls.push(args);
      return JSON.stringify({
        saved: cachePath,
        sn: 'NSBB22100D59F7B',
        vin_sn: 'NSB023567819006',
      });
    },
    readFile: () => cacheJson,
  });

  const code = runLp(['--sn', 'NSBB22100D59F7B', '--vin', 'LSV2BDDG6SN016885'], io);

  assert.equal(code, 0);
  assert.equal(stderr(), '');
  assert.deepEqual(spawnCalls[0], [
    'query.py',
    '--sn', 'NSBB22100D59F7B',
    '--vin', 'LSV2BDDG6SN016885',
    '--source', 'both',
  ]);
  const lines = parseNdjson(stdout());
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], {
    type: 'meta',
    sn: 'NSBB22100D59F7B',
    recordCount: 1,
    warning: 'The current SN and VIN do not match.',
  });
});

test('runLp omits warning in meta line when SN and VIN match or VIN is unresolved', () => {
  const cachePath = '/cache/downloads/raw_NSBB22100D59F7B.json';
  const cacheJson = JSON.stringify({ datas: [], sn: 'NSBB22100D59F7B' });

  for (const vinSn of ['NSBB22100D59F7B', 'nsbb22100d59f7b', null]) {
    const { io, stdout, stderr } = makeTestIo({
      spawn: () => JSON.stringify({
        saved: cachePath,
        sn: 'NSBB22100D59F7B',
        vin_sn: vinSn,
      }),
      readFile: () => cacheJson,
    });

    const code = runLp(['--sn', 'NSBB22100D59F7B', '--vin', 'LSV2BDDG6SN016885'], io);
    assert.equal(code, 0);
    assert.equal(stderr(), '');
    const [meta] = parseNdjson(stdout());
    assert.deepEqual(meta, {
      type: 'meta',
      sn: 'NSBB22100D59F7B',
      recordCount: 0,
    });
    assert.equal('warning' in meta, false);
  }
});

test('runLp parses inline datas fallback when query.py returns datas directly on stdout', () => {
  let readFileCalled = false;
  const { io, stdout, stderr } = makeTestIo({
    spawn: () => JSON.stringify({
      datas: [
        { FG_log_0: '1777815062 6 2004 2 1 128' },
        { FG_log_0: '1777815382 1 2075 0 0' },
      ],
      count: 2,
      total_size: 90,
      sn: 'NSBB22100D59F7B',
      vin_sn: null,
    }),
    readFile: () => {
      readFileCalled = true;
      throw new Error('unexpected readFile');
    },
  });

  const code = runLp(['--sn', 'NSBB22100D59F7B'], io);

  assert.equal(code, 0);
  assert.equal(stderr(), '');
  assert.equal(readFileCalled, false);
  const lines = parseNdjson(stdout());
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[0], {
    type: 'meta',
    sn: 'NSBB22100D59F7B',
    recordCount: 2,
  });
  assert.deepEqual(lines[1], {
    type: 'record',
    time: '2026-05-03 21:31:02',
    eventId: 2004,
    source: 'LTE',
    message: 'Ble send pkt len: 128 to mcu',
  });
  assert.deepEqual(lines[2], {
    type: 'record',
    time: '2026-05-03 21:36:22',
    eventId: 2075,
    source: 'BLE',
    message: 'celluar network working',
  });
});

test('runLp handles local content fallback and plain CSV saved fallback from query.py', () => {
  const localFallback = makeTestIo({
    spawn: () => JSON.stringify({
      source: 'local',
      filename: '/repo/raw_NSBB22100D59F7B.csv',
      content: SAMPLE_RAW,
    }),
    readFile: () => { throw new Error('unexpected readFile'); },
  });
  const localCode = runLp(['--sn', 'NSBB22100D59F7B'], localFallback.io);
  assert.equal(localCode, 0);
  assert.equal(localFallback.stderr(), '');
  const localLines = parseNdjson(localFallback.stdout());
  assert.equal(localLines.length, 3);
  assert.deepEqual(localLines[0], { type: 'meta', sn: 'NSBB22100D59F7B', recordCount: 2 });

  const plainSaved = makeTestIo({
    spawn: () => JSON.stringify({
      saved: '/cache/raw_NSBB22100D59F7B.csv',
      sn: 'NSBB22100D59F7B',
      vin_sn: null,
    }),
    readFile: () => SAMPLE_RAW,
  });
  const plainCode = runLp(['--sn', 'NSBB22100D59F7B'], plainSaved.io);
  assert.equal(plainCode, 0);
  assert.equal(plainSaved.stderr(), '');
  const plainLines = parseNdjson(plainSaved.stdout());
  assert.equal(plainLines.length, 3);
  assert.deepEqual(plainLines[0], { type: 'meta', sn: 'NSBB22100D59F7B', recordCount: 2 });
});

test('runLp extracts JSON error from subprocess stdout on non-zero exit', () => {
  const { io, stdout, stderr } = makeTestIo({
    spawn: () => {
      const err = new Error('Command failed: python query.py');
      err.status = 2;
      err.stdout = JSON.stringify({ error: 'could not resolve SN from VIN LSV2BDDG6SN016885' }) + '\n';
      err.stderr = '[dbg] verbose query.py stderr noise\n';
      throw err;
    },
  });

  const code = runLp(['--vin', 'LSV2BDDG6SN016885'], io);
  const errObj = assertJsonError(code, stdout(), stderr());
  assert.equal(errObj.error, 'could not resolve SN from VIN LSV2BDDG6SN016885');
});

test('runLp falls back to subprocess stderr or error message on non-zero exit without JSON stdout', () => {
  const withStderr = makeTestIo({
    spawn: () => {
      const err = new Error('Command failed: python query.py');
      err.status = 1;
      err.stdout = '';
      err.stderr = 'Traceback: network unreachable\n';
      throw err;
    },
  });
  const stderrCode = runLp(['--sn', 'NSBB22100D59F7B'], withStderr.io);
  const stderrObj = assertJsonError(stderrCode, withStderr.stdout(), withStderr.stderr());
  assert.equal(stderrObj.error, 'Traceback: network unreachable');

  const plainError = makeTestIo({
    spawn: () => {
      throw new Error('spawn ENOENT');
    },
  });
  const plainCode = runLp(['--sn', 'NSBB22100D59F7B'], plainError.io);
  const plainObj = assertJsonError(plainCode, plainError.stdout(), plainError.stderr());
  assert.equal(plainObj.error, 'spawn ENOENT');
});

test('runLp emits JSON error on stderr when subprocess returns error JSON or invalid JSON on exit 0', () => {
  const errorJson = makeTestIo({
    spawn: () => JSON.stringify({ error: 'No valid cloud provider configured' }) + '\n',
  });
  const errCode = runLp(['--sn', 'NSBB22100D59F7B'], errorJson.io);
  const errObj = assertJsonError(errCode, errorJson.stdout(), errorJson.stderr());
  assert.equal(errObj.error, 'No valid cloud provider configured');

  const invalidJson = makeTestIo({
    spawn: () => 'not valid json',
  });
  const badCode = runLp(['--sn', 'NSBB22100D59F7B'], invalidJson.io);
  assertJsonError(badCode, invalidJson.stdout(), invalidJson.stderr(), /invalid JSON response from query\.py/);
});

test('runLp emits JSON error on stderr and exits 1 when Download Cache JSON is corrupt or truncated', () => {
  const cases = [
    { saved: 'downloads/raw_NSBB22100D59F7B.json', content: '{"datas": [{"FG_log_0": "1777815062' },
    { saved: 'downloads/raw_NSBB22100D59F7B.JSON', content: 'not json at all' },
    { saved: 'downloads/raw_NSBB22100D59F7B.cache', content: '  {"datas": [truncated' },
    { saved: 'downloads/raw_NSBB22100D59F7B.cache', content: '  [{"broken":' },
  ];

  for (const { saved, content } of cases) {
    const { io, stdout, stderr } = makeTestIo({
      spawn: () => JSON.stringify({ saved, sn: 'NSBB22100D59F7B', vin_sn: null }),
      readFile: () => content,
    });
    const code = runLp(['--sn', 'NSBB22100D59F7B'], io);
    assertJsonError(code, stdout(), stderr(), /invalid Download Cache JSON/);
  }
});

test('runLp rejects invalid --sn in cloud mode and --file combined with --vin without spawning', () => {
  let spawned = false;
  const badSn = makeTestIo({
    spawn: () => { spawned = true; return '{}'; },
  });
  const badSnCode = runLp(['--sn', 'SHORT'], badSn.io);
  assertJsonError(badSnCode, badSn.stdout(), badSn.stderr());
  assert.equal(spawned, false);

  const fileWithVin = makeTestIo({
    spawn: () => { spawned = true; return '{}'; },
  });
  const comboCode = runLp(['--file', 'raw_NSB023567819006.txt', '--vin', 'LSV2BDDG6SN016885'], fileWithVin.io);
  assertJsonError(comboCode, fileWithVin.stdout(), fileWithVin.stderr(), /--vin/);
  assert.equal(spawned, false);
});

test('runLp rejects empty --file even when --sn is provided without spawning subprocess', () => {
  for (const emptyPath of ['', '   ']) {
    let spawned = false;
    const { io, stdout, stderr } = makeTestIo({
      spawn: () => { spawned = true; return '{}'; },
    });
    const code = runLp(['--file', emptyPath, '--sn', 'NSB023567819006'], io);
    assertJsonError(code, stdout(), stderr(), /--file/);
    assert.equal(spawned, false);
  }
});

test('runLp applies --tz and --output on cloud fetch path and validates them before spawning', () => {
  const writes = [];
  const cachePath = '/cache/downloads/raw_NSBB22100D59F7B.json';
  const cacheJson = JSON.stringify({
    datas: [{ FG_log_0: '1777815062 6 2004 2 1 128' }],
    sn: 'NSBB22100D59F7B',
  });

  const { io, stdout, stderr } = makeTestIo({
    spawn: () => JSON.stringify({ saved: cachePath, sn: 'NSBB22100D59F7B', vin_sn: null }),
    readFile: () => cacheJson,
    writeFile: (filePath, data) => { writes.push({ filePath, data }); },
  });

  const code = runLp(
    ['--sn', 'NSBB22100D59F7B', '--tz', '0', '--output', 'cloud/out.ndjson'],
    io
  );

  assert.equal(code, 0);
  assert.equal(stderr(), '');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].filePath, 'cloud/out.ndjson');
  assert.equal(writes[0].data, stdout());

  const lines = parseNdjson(stdout());
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], { type: 'meta', sn: 'NSBB22100D59F7B', recordCount: 1 });
  assert.equal(lines[1].time, '2026-05-03 13:31:02');

  let spawned = false;
  const badTz = makeTestIo({
    spawn: () => { spawned = true; return '{}'; },
  });
  assertJsonError(runLp(['--sn', 'NSBB22100D59F7B', '--tz', 'bad'], badTz.io), badTz.stdout(), badTz.stderr(), /--tz/);
  assert.equal(spawned, false);

  const emptyOut = makeTestIo({
    spawn: () => { spawned = true; return '{}'; },
  });
  assertJsonError(runLp(['--sn', 'NSBB22100D59F7B', '--output', ''], emptyOut.io), emptyOut.stdout(), emptyOut.stderr(), /--output/);
  assert.equal(spawned, false);
});

test('runLp --times-only with --sn emits a single meta line with receiveTimes and no record lines', () => {
  const spawnCalls = [];
  let readFileCalled = false;
  let saveCsvCalled = false;

  const { io, stdout, stderr } = makeTestIo({
    spawn: (cmd, args, opts) => {
      spawnCalls.push({ cmd, args, opts });
      return JSON.stringify({
        sn: 'NSBB22100D59F7B',
        vin_sn: null,
        receive_times: [1777815062, 1777815382],
      }) + '\n';
    },
    readFile: () => {
      readFileCalled = true;
      throw new Error('unexpected readFile');
    },
    saveConvertedCsv: () => {
      saveCsvCalled = true;
    },
  });

  const code = runLp(
    ['--times-only', '--sn', 'NSBB22100D59F7B', '--start', '2026-05-01', '--end', '2026-05-03', '--source', 'aliyun'],
    io
  );

  assert.equal(code, 0);
  assert.equal(stderr(), '');
  assert.equal(readFileCalled, false);
  assert.equal(saveCsvCalled, false);
  assert.equal(spawnCalls.length, 1);
  assert.deepEqual(spawnCalls[0].args, [
    'query.py',
    '--sn', 'NSBB22100D59F7B',
    '--start', '2026-05-01',
    '--end', '2026-05-03',
    '--source', 'aliyun',
    '--times-only',
  ]);

  const lines = parseNdjson(stdout());
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0], {
    type: 'meta',
    sn: 'NSBB22100D59F7B',
    vin_sn: null,
    receiveTimes: [1777815062, 1777815382],
  });
  assert.equal('recordCount' in lines[0], false);
  assert.equal('warning' in lines[0], false);
});

test('runLp --times-only sorts receiveTimes numerically as epoch-second numbers and handles empty arrays', () => {
  const unsorted = makeTestIo({
    spawn: () => JSON.stringify({
      sn: 'NSBB22100D59F7B',
      vin_sn: null,
      receive_times: [1777815382, 900000000, '1777815062', 1000000000],
    }),
  });
  const unsortedCode = runLp(['--times-only', '--sn', 'NSBB22100D59F7B'], unsorted.io);
  assert.equal(unsortedCode, 0);
  assert.equal(unsorted.stderr(), '');
  const unsortedLines = parseNdjson(unsorted.stdout());
  assert.equal(unsortedLines.length, 1);
  assert.deepEqual(unsortedLines[0], {
    type: 'meta',
    sn: 'NSBB22100D59F7B',
    vin_sn: null,
    receiveTimes: [900000000, 1000000000, 1777815062, 1777815382],
  });

  const empty = makeTestIo({
    spawn: () => JSON.stringify({
      sn: 'NSBB22100D59F7B',
      vin_sn: null,
      receive_times: [],
    }),
  });
  const emptyCode = runLp(['--times-only', '--sn', 'NSBB22100D59F7B'], empty.io);
  assert.equal(emptyCode, 0);
  assert.equal(empty.stderr(), '');
  assert.deepEqual(parseNdjson(empty.stdout()), [{
    type: 'meta',
    sn: 'NSBB22100D59F7B',
    vin_sn: null,
    receiveTimes: [],
  }]);

  for (const badPayload of [
    { sn: 'NSBB22100D59F7B', vin_sn: null },
    { sn: 'NSBB22100D59F7B', vin_sn: null, receive_times: ['not-a-time'] },
    { sn: 'NSBB22100D59F7B', vin_sn: null, receive_times: [null] },
  ]) {
    const bad = makeTestIo({
      spawn: () => JSON.stringify(badPayload),
    });
    const badCode = runLp(['--times-only', '--sn', 'NSBB22100D59F7B'], bad.io);
    assertJsonError(badCode, bad.stdout(), bad.stderr(), /receive_times/);
  }
});

test('runLp --times-only rejects --file and missing --sn/--vin without spawning or reading files', () => {
  for (const argv of [
    ['--times-only', '--file', 'raw_NSB023567819006.txt'],
    ['--times-only', '--file', 'raw_NSB023567819006.txt', '--sn', 'NSB023567819006'],
  ]) {
    let spawned = false;
    let readCalled = false;
    const { io, stdout, stderr } = makeTestIo({
      spawn: () => { spawned = true; return '{}'; },
      readFile: () => { readCalled = true; return SAMPLE_RAW; },
    });
    const code = runLp(argv, io);
    assertJsonError(code, stdout(), stderr(), /--times-only.*--file|--file.*--times-only/);
    assert.equal(spawned, false);
    assert.equal(readCalled, false);
  }

  let spawned = false;
  const noId = makeTestIo({
    spawn: () => { spawned = true; return '{}'; },
  });
  const noIdCode = runLp(['--times-only'], noId.io);
  assertJsonError(noIdCode, noId.stdout(), noId.stderr(), /--sn|--vin/);
  assert.equal(spawned, false);
});

test('runLp --times-only supports --vin alone and emits warning on SN/VIN mismatch', () => {
  const vinSpawnCalls = [];
  const vinOnly = makeTestIo({
    spawn: (cmd, args) => {
      vinSpawnCalls.push(args);
      return JSON.stringify({
        sn: 'NSBB22100D59F7B',
        vin_sn: 'NSBB22100D59F7B',
        receive_times: [1777815062],
      });
    },
  });
  const vinCode = runLp(['--times-only', '--vin', 'LSV2BDDG6SN016885'], vinOnly.io);
  assert.equal(vinCode, 0);
  assert.equal(vinOnly.stderr(), '');
  assert.deepEqual(vinSpawnCalls[0], [
    'query.py',
    '--vin', 'LSV2BDDG6SN016885',
    '--source', 'both',
    '--times-only',
  ]);
  const vinLines = parseNdjson(vinOnly.stdout());
  assert.equal(vinLines.length, 1);
  assert.deepEqual(vinLines[0], {
    type: 'meta',
    sn: 'NSBB22100D59F7B',
    vin_sn: 'NSBB22100D59F7B',
    receiveTimes: [1777815062],
  });
  assert.equal('warning' in vinLines[0], false);

  const mismatch = makeTestIo({
    spawn: () => JSON.stringify({
      sn: 'NSBB22100D59F7B',
      vin_sn: 'NSB023567819006',
      receive_times: [1777815382, 1777815062],
    }),
  });
  const mismatchCode = runLp(
    ['--times-only', '--sn', 'NSBB22100D59F7B', '--vin', 'LSV2BDDG6SN016885'],
    mismatch.io
  );
  assert.equal(mismatchCode, 0);
  assert.equal(mismatch.stderr(), '');
  const mismatchLines = parseNdjson(mismatch.stdout());
  assert.equal(mismatchLines.length, 1);
  assert.deepEqual(mismatchLines[0], {
    type: 'meta',
    sn: 'NSBB22100D59F7B',
    vin_sn: 'NSB023567819006',
    receiveTimes: [1777815062, 1777815382],
    warning: 'The current SN and VIN do not match.',
  });
});

test('runLp --times-only emits JSON error on stderr and exits non-zero on subprocess failure', () => {
  const nonZeroJson = makeTestIo({
    spawn: () => {
      const err = new Error('Command failed: python query.py');
      err.status = 2;
      err.stdout = JSON.stringify({ error: 'Cloud status query failed; retry or select another source' }) + '\n';
      err.stderr = '[dbg] trace details\n';
      throw err;
    },
  });
  const jsonCode = runLp(['--times-only', '--sn', 'NSBB22100D59F7B'], nonZeroJson.io);
  const jsonErr = assertJsonError(jsonCode, nonZeroJson.stdout(), nonZeroJson.stderr());
  assert.equal(jsonErr.error, 'Cloud status query failed; retry or select another source');

  const stderrFallback = makeTestIo({
    spawn: () => {
      const err = new Error('Command failed: python query.py');
      err.status = 1;
      err.stdout = '';
      err.stderr = 'Connection timed out\n';
      throw err;
    },
  });
  const stderrCode = runLp(['--times-only', '--sn', 'NSBB22100D59F7B'], stderrFallback.io);
  const stderrErr = assertJsonError(stderrCode, stderrFallback.stdout(), stderrFallback.stderr());
  assert.equal(stderrErr.error, 'Connection timed out');

  const exitZeroError = makeTestIo({
    spawn: () => JSON.stringify({ error: 'No valid cloud provider configured' }),
  });
  const zeroCode = runLp(['--times-only', '--sn', 'NSBB22100D59F7B'], exitZeroError.io);
  const zeroErr = assertJsonError(zeroCode, exitZeroError.stdout(), exitZeroError.stderr());
  assert.equal(zeroErr.error, 'No valid cloud provider configured');
});

test('runLp --times-only with --output writes the single meta line matching stdout', () => {
  const writes = [];
  const { io, stdout, stderr } = makeTestIo({
    spawn: () => JSON.stringify({
      sn: 'NSBB22100D59F7B',
      vin_sn: null,
      receive_times: [1777815382, 1777815062],
    }),
    writeFile: (filePath, data) => {
      writes.push({ filePath, data });
    },
  });

  const code = runLp(['--times-only', '--sn', 'NSBB22100D59F7B', '--output', 'out/times.ndjson'], io);
  assert.equal(code, 0);
  assert.equal(stderr(), '');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].filePath, 'out/times.ndjson');
  assert.equal(writes[0].data, stdout());
  assert.deepEqual(parseNdjson(writes[0].data), [{
    type: 'meta',
    sn: 'NSBB22100D59F7B',
    vin_sn: null,
    receiveTimes: [1777815062, 1777815382],
  }]);

  const writeFailure = makeTestIo({
    spawn: () => JSON.stringify({
      sn: 'NSBB22100D59F7B',
      vin_sn: null,
      receive_times: [1777815062],
    }),
    writeFile: p => {
      throw new Error(`EACCES: permission denied, open '${p}'`);
    },
  });
  const failCode = runLp(['--times-only', '--sn', 'NSBB22100D59F7B', '--output', '/ro/times.ndjson'], writeFailure.io);
  assertJsonError(failCode, writeFailure.stdout(), writeFailure.stderr(), /EACCES/);
});
