import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadDictionary } from './src/dictionary.js';
import { extractSn, validateSn } from './src/sn.js';
import { parseRawText } from './src/parser.js';
import { formatRecord, setTimezoneOffsetHours } from './src/formatter.js';
import { buildQueryArgs, snVinMismatchWarning } from './src/remoteQuery.js';
import { saveConvertedCsv } from './src/downloads.js';

const PROJECT_ROOT = fileURLToPath(new URL('.', import.meta.url));
const DEFAULT_DICTIONARY_PATH = fileURLToPath(new URL('./event_trace.csv', import.meta.url));
const DEFAULT_DOWNLOADS_DIR = fileURLToPath(new URL('./downloads', import.meta.url));
const VALID_SOURCES = new Set(['aliyun', 'tencent', 'both']);
const DEFAULT_TZ_OFFSET_HOURS = 8;
const CSV_HEADER = 'FG_log_0,__source__,__tag__:__client_ip__,__tag__:__pack_id__,__tag__:__receive_time__,__tag__:e,__tag__:sn,__tag__:t,__time__,__topic__';

let cachedPython = null;

function detectPython() {
  if (cachedPython) return cachedPython;
  for (const cmd of ['py', 'python3', 'python']) {
    try {
      const exe = execSync(
        `${cmd} -c "import sys; print(sys.executable)"`,
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
      ).trim();
      if (exe && fs.existsSync(exe)) {
        cachedPython = exe;
        return exe;
      }
    } catch {
      // not available, try next
    }
  }
  throw new Error('Python not found. Please install Python and ensure it is in your PATH.');
}

function createDefaultIo() {
  return {
    stdout: text => process.stdout.write(text),
    stderr: text => process.stderr.write(text),
    readFile: filePath => fs.readFileSync(filePath, 'utf8'),
    writeFile: (filePath, data) => fs.writeFileSync(filePath, data, 'utf8'),
    saveConvertedCsv: (sn, csvText) => saveConvertedCsv(DEFAULT_DOWNLOADS_DIR, sn, csvText),
    spawn: (command, cmdArgs, options) => {
      const executable = command === 'python' ? detectPython() : command;
      return execFileSync(executable, cmdArgs, options);
    },
    env: process.env,
  };
}

function datasToCsv(datas) {
  const rows = datas.map(d => {
    const fg = String(d?.FG_log_0 ?? '').replace(/"/g, '""');
    const fields = [
      d?.__source__,
      d?.['__tag__:__client_ip__'],
      d?.['__tag__:__pack_id__'],
      d?.['__tag__:__receive_time__'],
      d?.['__tag__:e'],
      d?.['__tag__:sn'],
      d?.['__tag__:t'],
      d?.['__time__'],
      d?.['__topic__'],
    ].map(x => (x === undefined || x === null ? '' : String(x)));
    return `"${fg}",${fields.join(',')}`;
  });
  return rows.length > 0 ? `${CSV_HEADER}\n${rows.join('\n')}` : `${CSV_HEADER}\n`;
}

function parseTzOffset(raw) {
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function resolveTzOffset(tzFlag, env) {
  if (tzFlag !== undefined) {
    const parsed = parseTzOffset(tzFlag);
    if (parsed === null) {
      throw new Error(`--tz must be a finite number of hours, got: ${tzFlag}`);
    }
    return parsed;
  }
  return parseTzOffset(env?.TIMEZONE_OFFSET_HOURS) ?? DEFAULT_TZ_OFFSET_HOURS;
}

function writeError(runtime, message) {
  runtime.stderr(JSON.stringify({ error: message }) + '\n');
  return 1;
}

function rewriteNegativeTzArg(args) {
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

function extractSpawnError(err) {
  if (err && err.stdout) {
    const rawStdout = Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : String(err.stdout);
    try {
      const parsed = JSON.parse(rawStdout);
      if (parsed && typeof parsed.error === 'string' && parsed.error.trim() !== '') {
        return parsed.error;
      }
    } catch {
      // stdout was not JSON
    }
  }
  if (err && err.stderr) {
    const rawStderr = (Buffer.isBuffer(err.stderr) ? err.stderr.toString('utf8') : String(err.stderr)).trim();
    if (rawStderr !== '') {
      return rawStderr;
    }
  }
  return err instanceof Error ? err.message : String(err);
}

function invokeQueryScript(queryArgs, runtime) {
  let out;
  try {
    out = runtime.spawn('python', queryArgs, {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: PROJECT_ROOT,
    });
  } catch (err) {
    throw new Error(extractSpawnError(err));
  }
  const rawOut = Buffer.isBuffer(out) ? out.toString('utf8') : String(out ?? '');
  let result;
  try {
    result = JSON.parse(rawOut);
  } catch {
    throw new Error('invalid JSON response from query.py');
  }
  if (result && result.error) {
    throw new Error(String(result.error));
  }
  return result;
}

function normalizeReceiveTimes(rawTimes) {
  if (!Array.isArray(rawTimes)) {
    throw new Error('unexpected response from query.py: missing receive_times array');
  }
  const normalized = rawTimes.map(value => {
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        throw new Error('unexpected response from query.py: invalid receive_times entry');
      }
      return value;
    }
    if (typeof value === 'string' && value.trim() !== '') {
      const parsed = Number(value.trim());
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
    throw new Error('unexpected response from query.py: invalid receive_times entry');
  });
  return normalized.sort((a, b) => a - b);
}

function resolveCloudPayload(result, requestedSn, runtime) {
  if (result && typeof result.saved === 'string') {
    const content = runtime.readFile(result.saved);
    let parsed = null;
    let isJson = false;
    try {
      parsed = JSON.parse(content);
      isJson = true;
    } catch {
      // plain CSV/raw text file
    }
    if (isJson) {
      if (!parsed || !Array.isArray(parsed.datas)) {
        throw new Error('unexpected Download Cache JSON format');
      }
      const sn = validateSn(result.sn || parsed.sn || requestedSn);
      const rawText = datasToCsv(parsed.datas);
      runtime.saveConvertedCsv(sn, rawText);
      return { sn, rawText };
    }
    const sn = validateSn(result.sn || requestedSn);
    return { sn, rawText: content };
  }
  if (result && typeof result.content === 'string') {
    const sn = validateSn(result.sn || requestedSn);
    return { sn, rawText: result.content };
  }
  if (result && Array.isArray(result.datas)) {
    const sn = validateSn(result.sn || requestedSn);
    return { sn, rawText: datasToCsv(result.datas) };
  }
  throw new Error('unexpected response from query.py');
}

export function runLp(args, io = {}) {
  const runtime = { ...createDefaultIo(), ...io };
  try {
    const { values } = parseArgs({
      args: rewriteNegativeTzArg(args),
      options: {
        file: { type: 'string' },
        sn: { type: 'string' },
        vin: { type: 'string' },
        start: { type: 'string' },
        end: { type: 'string' },
        source: { type: 'string' },
        'times-only': { type: 'boolean', default: false },
        tz: { type: 'string' },
        output: { type: 'string' },
      },
      strict: true,
    });

    const timesOnly = Boolean(values['times-only']);

    if (timesOnly && values.file !== undefined) {
      throw new Error('--times-only cannot be used with --file');
    }
    if (timesOnly && !values.sn && !values.vin) {
      throw new Error('--times-only requires --sn or --vin');
    }
    if (!values.file && !values.sn && !values.vin) {
      throw new Error('provide --file, --sn, or --vin');
    }
    if (values.output !== undefined && values.output.trim() === '') {
      throw new Error('--output requires a non-empty file path');
    }

    setTimezoneOffsetHours(resolveTzOffset(values.tz, runtime.env));

    let sn;
    let rawText;
    let warning = null;

    if (values.file) {
      if (values.vin !== undefined) {
        throw new Error('--vin cannot be used with --file');
      }
      sn = values.sn !== undefined
        ? validateSn(values.sn)
        : extractSn(path.basename(values.file));
      rawText = runtime.readFile(values.file);
    } else {
      const requestedSn = values.sn !== undefined ? validateSn(values.sn) : undefined;
      const requestedVin = values.vin !== undefined ? values.vin.trim() : undefined;
      if (values.vin !== undefined && requestedVin === '') {
        throw new Error('--vin requires a non-empty value');
      }
      const source = (values.source ?? 'both').trim().toLowerCase();
      if (!VALID_SOURCES.has(source)) {
        throw new Error(`--source must be one of aliyun, tencent, both; got: ${values.source}`);
      }
      const queryArgs = buildQueryArgs({
        sn: requestedSn,
        vin: requestedVin,
        start: values.start,
        end: values.end,
        source,
        timesOnly,
      });
      const result = invokeQueryScript(queryArgs, runtime);
      warning = snVinMismatchWarning({ sn: requestedSn, vin: requestedVin, vinSn: result?.vin_sn });
      if (timesOnly) {
        const resolvedSn = validateSn(result?.sn || requestedSn);
        const receiveTimes = normalizeReceiveTimes(result?.receive_times);
        const meta = {
          type: 'meta',
          sn: resolvedSn,
          vin_sn: result?.vin_sn ?? null,
          receiveTimes,
        };
        if (warning) {
          meta.warning = warning;
        }
        const payload = JSON.stringify(meta) + '\n';
        if (values.output !== undefined) {
          runtime.writeFile(values.output, payload);
        }
        runtime.stdout(payload);
        return 0;
      }
      ({ sn, rawText } = resolveCloudPayload(result, requestedSn, runtime));
    }

    const dictionary = runtime.dictionary ?? loadDictionary(DEFAULT_DICTIONARY_PATH);
    const records = parseRawText(rawText).map(r => formatRecord(r, dictionary));

    const meta = { type: 'meta', sn, recordCount: records.length };
    if (warning) {
      meta.warning = warning;
    }

    const lines = [
      JSON.stringify(meta),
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
