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

test('runLp --file emits NDJSON with meta line first then record lines', () => {
  const { io, stdout, stderr } = makeTestIo();
  const code = runLp(['--file', 'raw_NSB023567819006.txt'], io);

  assert.equal(code, 0);
  assert.equal(stderr(), '');
  assert.ok(stdout().endsWith('\n'), 'output should end with a newline');

  const lines = stdout().trim().split('\n').map(line => JSON.parse(line));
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
  const [meta] = stdout().trim().split('\n').map(line => JSON.parse(line));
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
  const [meta] = stdout().trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(meta, {
    type: 'meta',
    sn: 'NSBB22100D59F7B',
    recordCount: 2,
  });
});

test('runLp emits JSON error on stderr and exits non-zero for non-conforming filename without --sn', () => {
  const { io, stdout, stderr } = makeTestIo();
  const code = runLp(['--file', 'badname.txt'], io);

  assert.notEqual(code, 0);
  assert.equal(stdout(), '');
  const errObj = JSON.parse(stderr().trim());
  assert.equal(typeof errObj.error, 'string');
  assert.match(errObj.error, /filename must match/);
});

test('runLp emits JSON error on stderr and exits non-zero for invalid --sn override', () => {
  const { io, stdout, stderr } = makeTestIo();
  const code = runLp(['--file', 'adhoc_dump.txt', '--sn', 'TOO_SHORT'], io);

  assert.notEqual(code, 0);
  assert.equal(stdout(), '');
  const errObj = JSON.parse(stderr().trim());
  assert.equal(typeof errObj.error, 'string');
  assert.ok(errObj.error.length > 0);
});

test('runLp emits JSON error on stderr and exits non-zero when --file is missing', () => {
  const { io, stdout, stderr } = makeTestIo();
  const code = runLp([], io);

  assert.notEqual(code, 0);
  assert.equal(stdout(), '');
  const errObj = JSON.parse(stderr().trim());
  assert.match(errObj.error, /--file/);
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

  assert.notEqual(code, 0);
  assert.equal(stdout(), '');
  const errObj = JSON.parse(stderr().trim());
  assert.match(errObj.error, /ENOENT/);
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

  assert.notEqual(code, 0);
  assert.equal(stdout(), '');
  const errObj = JSON.parse(stderr().trim());
  assert.match(errObj.error, /EACCES/);
});

test('runLp emits meta line with recordCount 0 and no record lines on empty parse', () => {
  const { io, stdout, stderr } = makeTestIo({
    readFile: () => 'FG_log_0\n""\n',
  });
  const code = runLp(['--file', 'raw_NSB023567819006.txt'], io);

  assert.equal(code, 0);
  assert.equal(stderr(), '');
  const rawLines = stdout().trim().split('\n');
  assert.equal(rawLines.length, 1);
  assert.deepEqual(JSON.parse(rawLines[0]), {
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
    const lines = out.trim().split('\n').map(line => JSON.parse(line));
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
    const lines = stdout.trim().split('\n').map(line => JSON.parse(line));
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
  const utcLines = utc.stdout().trim().split('\n').map(line => JSON.parse(line));
  assert.equal(utcLines[1].time, '2026-05-03 13:31:02');
  assert.equal(utcLines[2].time, '2026-05-03 13:36:22');

  const utcPlus8 = makeTestIo();
  const utcPlus8Code = runLp(['--file', 'raw_NSB023567819006.txt', '--tz', '8'], utcPlus8.io);

  assert.equal(utcPlus8Code, 0);
  assert.equal(utcPlus8.stderr(), '');
  const utcPlus8Lines = utcPlus8.stdout().trim().split('\n').map(line => JSON.parse(line));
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
  const lines = defaulted.stdout().trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines[1].time, '2026-05-03 21:31:02');
});

test('runLp falls back to TIMEZONE_OFFSET_HOURS env var when --tz is omitted and lets --tz override it', () => {
  const fromEnv = makeTestIo({ env: { TIMEZONE_OFFSET_HOURS: '0' } });
  const envCode = runLp(['--file', 'raw_NSB023567819006.txt'], fromEnv.io);
  assert.equal(envCode, 0);
  assert.equal(fromEnv.stderr(), '');
  const envLines = fromEnv.stdout().trim().split('\n').map(line => JSON.parse(line));
  assert.equal(envLines[1].time, '2026-05-03 13:31:02');

  const flagWins = makeTestIo({ env: { TIMEZONE_OFFSET_HOURS: '0' } });
  const flagCode = runLp(['--file', 'raw_NSB023567819006.txt', '--tz', '2'], flagWins.io);
  assert.equal(flagCode, 0);
  assert.equal(flagWins.stderr(), '');
  const flagLines = flagWins.stdout().trim().split('\n').map(line => JSON.parse(line));
  assert.equal(flagLines[1].time, '2026-05-03 15:31:02');

  const invalidEnv = makeTestIo({ env: { TIMEZONE_OFFSET_HOURS: 'not-a-number' } });
  const invalidEnvCode = runLp(['--file', 'raw_NSB023567819006.txt'], invalidEnv.io);
  assert.equal(invalidEnvCode, 0);
  const invalidEnvLines = invalidEnv.stdout().trim().split('\n').map(line => JSON.parse(line));
  assert.equal(invalidEnvLines[1].time, '2026-05-03 21:31:02');
});

test('runLp supports negative --tz values in both space-separated and equals forms', () => {
  const spaced = makeTestIo();
  const spacedCode = runLp(['--file', 'raw_NSB023567819006.txt', '--tz', '-5'], spaced.io);
  assert.equal(spacedCode, 0);
  assert.equal(spaced.stderr(), '');
  const spacedLines = spaced.stdout().trim().split('\n').map(line => JSON.parse(line));
  assert.equal(spacedLines[1].time, '2026-05-03 08:31:02');

  const equalsForm = makeTestIo();
  const equalsCode = runLp(['--file', 'raw_NSB023567819006.txt', '--tz=-5'], equalsForm.io);
  assert.equal(equalsCode, 0);
  assert.equal(equalsForm.stderr(), '');
  const equalsLines = equalsForm.stdout().trim().split('\n').map(line => JSON.parse(line));
  assert.equal(equalsLines[1].time, '2026-05-03 08:31:02');
});

test('runLp emits JSON error on stderr and exits non-zero for invalid --tz values', () => {
  for (const bad of ['abc', '', '   ', 'Infinity']) {
    const { io, stdout, stderr } = makeTestIo();
    const code = runLp(['--file', 'raw_NSB023567819006.txt', '--tz', bad], io);
    assert.notEqual(code, 0, `expected non-zero exit for --tz ${JSON.stringify(bad)}`);
    assert.equal(stdout(), '');
    const errObj = JSON.parse(stderr().trim());
    assert.match(errObj.error, /--tz/);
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

  const lines = writes[0].data.trim().split('\n').map(line => JSON.parse(line));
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
  assert.notEqual(failCode, 0);
  assert.equal(failWrite.stdout(), '');
  const failErr = JSON.parse(failWrite.stderr().trim());
  assert.match(failErr.error, /EACCES/);

  let writeCalled = false;
  const emptyPath = makeTestIo({
    writeFile: () => { writeCalled = true; },
  });
  const emptyCode = runLp(['--file', 'raw_NSB023567819006.txt', '--output', ''], emptyPath.io);
  assert.notEqual(emptyCode, 0);
  assert.equal(emptyPath.stdout(), '');
  assert.equal(writeCalled, false);
  const emptyErr = JSON.parse(emptyPath.stderr().trim());
  assert.match(emptyErr.error, /--output/);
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
    assert.ok(written.endsWith('\n'));
    const lines = written.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(lines.length, 3);
    assert.deepEqual(lines[0], { type: 'meta', sn: 'NSB023567819006', recordCount: 2 });
    assert.equal(lines[1].time, '2026-05-03 13:31:02');
    assert.equal(lines[2].time, '2026-05-03 13:36:22');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
