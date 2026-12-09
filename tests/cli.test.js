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
