import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadDictionary } from './src/dictionary.js';
import { extractSn } from './src/sn.js';
import { parseRawText } from './src/parser.js';
import { formatRecord, setTimezoneOffsetHours } from './src/formatter.js';

const DEFAULT_DICTIONARY_PATH = fileURLToPath(new URL('./event_trace.csv', import.meta.url));
const SN_VALUE_REGEX = /^[A-Za-z0-9]{15}$/;
const DEFAULT_TZ_OFFSET_HOURS = 8;

function createDefaultIo() {
  return {
    stdout: text => process.stdout.write(text),
    stderr: text => process.stderr.write(text),
    readFile: filePath => fs.readFileSync(filePath, 'utf8'),
    writeFile: (filePath, data) => fs.writeFileSync(filePath, data, 'utf8'),
    spawn: (command, cmdArgs, options) => execFileSync(command, cmdArgs, options),
    env: process.env,
  };
}

function resolveTzOffset(tzFlag, env) {
  if (tzFlag !== undefined) {
    const trimmed = String(tzFlag).trim();
    const parsed = Number(trimmed);
    if (trimmed === '' || !Number.isFinite(parsed)) {
      throw new Error(`--tz must be a finite number of hours, got: ${tzFlag}`);
    }
    return parsed;
  }
  const envVal = env?.TIMEZONE_OFFSET_HOURS;
  if (envVal !== undefined && String(envVal).trim() !== '') {
    const parsed = Number(envVal);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return DEFAULT_TZ_OFFSET_HOURS;
}

function writeError(runtime, message) {
  runtime.stderr(JSON.stringify({ error: message }) + '\n');
  return 1;
}

function normalizeArgs(args) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--') {
      out.push(...args.slice(i));
      break;
    }
    if (token === '--tz' && i + 1 < args.length && /^-\d+(\.\d+)?$/.test(args[i + 1])) {
      out.push(`--tz=${args[i + 1]}`);
      i += 1;
      continue;
    }
    out.push(token);
  }
  return out;
}

export function runLp(args, io = {}) {
  const runtime = { ...createDefaultIo(), ...io };
  try {
    const { values } = parseArgs({
      args: normalizeArgs(args),
      options: {
        file: { type: 'string' },
        sn: { type: 'string' },
        tz: { type: 'string' },
        output: { type: 'string' },
      },
      strict: true,
    });

    if (!values.file) {
      throw new Error('--file is required');
    }
    if (values.output !== undefined && values.output.trim() === '') {
      throw new Error('--output requires a non-empty file path');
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

    setTimezoneOffsetHours(resolveTzOffset(values.tz, runtime.env));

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

    const payload = lines.join('\n') + '\n';
    if (values.output !== undefined) {
      runtime.writeFile(values.output, payload);
    }
    runtime.stdout(payload);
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
