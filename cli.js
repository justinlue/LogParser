import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadDictionary } from './src/dictionary.js';
import { extractSn, validateSn } from './src/sn.js';
import { parseRawText } from './src/parser.js';
import { formatRecord, setTimezoneOffsetHours } from './src/formatter.js';
import { buildQueryArgs, snVinMismatchWarning } from './src/remoteQuery.js';
import { saveConvertedCsv } from './src/downloads.js';
import {
  detectPython,
  invokeQueryScript,
  normalizeReceiveTimes,
  resolveCloudPayload,
} from './src/lpCloud.js';

const DEFAULT_DICTIONARY_PATH = fileURLToPath(new URL('./event_trace.csv', import.meta.url));
const DEFAULT_DOWNLOADS_DIR = fileURLToPath(new URL('./downloads', import.meta.url));
const VALID_CLOUD_PROVIDERS = new Set(['aliyun', 'tencent', 'both']);
const DEFAULT_TZ_OFFSET_HOURS = 8;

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

function createRuntime(io = {}) {
  const defaults = createDefaultIo();
  const saveConvertedCsvFn = io.saveConvertedCsv ?? (
    io.writeFile
      ? (sn, csvText) => io.writeFile(path.join(DEFAULT_DOWNLOADS_DIR, `raw_${sn}_converted.csv`), csvText)
      : defaults.saveConvertedCsv
  );
  return {
    ...defaults,
    ...io,
    saveConvertedCsv: saveConvertedCsvFn,
  };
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

function emitPayload(runtime, payload, outputPath) {
  if (outputPath !== undefined) {
    runtime.writeFile(outputPath, payload);
  }
  runtime.stdout(payload);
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

export function runLp(args, io = {}) {
  const runtime = createRuntime(io);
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
    if (values.file !== undefined && values.file.trim() === '') {
      throw new Error('--file requires a non-empty file path');
    }
    if (timesOnly && !values.sn && !values.vin) {
      throw new Error('--times-only requires --sn or --vin');
    }
    if (values.file === undefined && !values.sn && !values.vin) {
      throw new Error('provide --file, --sn, or --vin');
    }
    if (values.output !== undefined && values.output.trim() === '') {
      throw new Error('--output requires a non-empty file path');
    }

    setTimezoneOffsetHours(resolveTzOffset(values.tz, runtime.env));

    let sn;
    let rawText;
    let warning = null;

    if (values.file !== undefined) {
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
      const cloudProvider = (values.source ?? 'both').trim().toLowerCase();
      if (!VALID_CLOUD_PROVIDERS.has(cloudProvider)) {
        throw new Error(`--source must be one of aliyun, tencent, both; got: ${values.source}`);
      }
      const queryArgs = buildQueryArgs({
        sn: requestedSn,
        vin: requestedVin,
        start: values.start,
        end: values.end,
        source: cloudProvider,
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
        emitPayload(runtime, JSON.stringify(meta) + '\n', values.output);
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

    emitPayload(runtime, lines.join('\n') + '\n', values.output);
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
