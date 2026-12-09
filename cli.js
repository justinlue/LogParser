import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadDictionary } from './src/dictionary.js';
import { extractSn } from './src/sn.js';
import { parseRawText } from './src/parser.js';
import { formatRecord } from './src/formatter.js';

const DEFAULT_DICTIONARY_PATH = fileURLToPath(new URL('./event_trace.csv', import.meta.url));
const SN_VALUE_REGEX = /^[A-Za-z0-9]{15}$/;

function createDefaultIo() {
  return {
    stdout: text => process.stdout.write(text),
    stderr: text => process.stderr.write(text),
    readFile: filePath => fs.readFileSync(filePath, 'utf8'),
    writeFile: (filePath, data) => fs.writeFileSync(filePath, data, 'utf8'),
    spawn: (command, cmdArgs, options) => execFileSync(command, cmdArgs, options),
  };
}

function writeError(runtime, message) {
  runtime.stderr(JSON.stringify({ error: message }) + '\n');
  return 1;
}

export function runLp(args, io = {}) {
  const runtime = { ...createDefaultIo(), ...io };
  try {
    const { values } = parseArgs({
      args,
      options: {
        file: { type: 'string' },
        sn: { type: 'string' },
      },
      strict: true,
    });

    if (!values.file) {
      throw new Error('--file is required');
    }

    let sn;
    if (values.sn !== undefined) {
      if (!SN_VALUE_REGEX.test(values.sn)) {
        throw new Error('sn must be a 15-character alphanumeric string');
      }
      sn = values.sn;
    } else {
      sn = extractSn(path.basename(values.file));
    }

    const rawText = runtime.readFile(values.file);
    const dictionary = runtime.dictionary ?? loadDictionary(DEFAULT_DICTIONARY_PATH);
    const records = parseRawText(rawText).map(r => formatRecord(r, dictionary));

    const lines = [
      JSON.stringify({ type: 'meta', sn, recordCount: records.length }),
      ...records.map(r => JSON.stringify({
        type: 'record',
        time: r.time,
        eventId: r.eventId,
        source: r.source,
        message: r.message,
      })),
    ];

    runtime.stdout(lines.join('\n') + '\n');
    return 0;
  } catch (err) {
    return writeError(runtime, err instanceof Error ? err.message : String(err));
  }
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  const entry = path.resolve(process.argv[1]);
  const self = path.resolve(fileURLToPath(import.meta.url));
  return process.platform === 'win32'
    ? entry.toLowerCase() === self.toLowerCase()
    : entry === self;
}

if (isDirectExecution()) {
  process.exitCode = runLp(process.argv.slice(2));
}
