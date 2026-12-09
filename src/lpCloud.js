import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateSn } from './sn.js';

const PROJECT_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CSV_HEADER = 'FG_log_0,__source__,__tag__:__client_ip__,__tag__:__pack_id__,__tag__:__receive_time__,__tag__:e,__tag__:sn,__tag__:t,__time__,__topic__';

let cachedPython = null;

export function detectPython() {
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

export function datasToCsv(datas) {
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

export function extractSpawnError(err) {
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

export function invokeQueryScript(queryArgs, runtime) {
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

export function normalizeReceiveTimes(rawTimes) {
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

export function resolveCloudPayload(result, requestedSn, runtime) {
  if (result && typeof result.saved === 'string') {
    const content = runtime.readFile(result.saved);
    const trimmed = content.trimStart();
    const isJson =
      result.saved.toLowerCase().endsWith('.json') ||
      trimmed.startsWith('{') ||
      trimmed.startsWith('[');
    if (isJson) {
      let parsed;
      try {
        parsed = JSON.parse(content);
      } catch {
        throw new Error('invalid Download Cache JSON');
      }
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
