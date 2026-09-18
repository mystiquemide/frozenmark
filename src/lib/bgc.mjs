// Shared bgc invocation helper — spawns the Bitget Agent CLI and parses JSON.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const run = promisify(execFile);
const ENV_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env');

let paperEnv;
function loadPaperEnv() {
  if (paperEnv) return paperEnv;
  const vars = {};
  if (existsSync(ENV_PATH)) {
    for (const line of readFileSync(ENV_PATH, 'utf8').split('\n')) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      if (m) vars[m[1]] = m[2].trim();
    }
  }
  const { BITGET_PAPER_API_KEY, BITGET_PAPER_SECRET_KEY, BITGET_PAPER_PASSPHRASE } = vars;
  paperEnv = BITGET_PAPER_API_KEY && BITGET_PAPER_SECRET_KEY && BITGET_PAPER_PASSPHRASE
    ? {
        BITGET_API_KEY: BITGET_PAPER_API_KEY,
        BITGET_SECRET_KEY: BITGET_PAPER_SECRET_KEY,
        BITGET_PASSPHRASE: BITGET_PAPER_PASSPHRASE,
      }
    : null;
  return paperEnv;
}

export function paperConfigured() {
  return loadPaperEnv() !== null;
}

export async function bgcRaw(argv, { paper = false } = {}) {
  const env = paper ? { ...process.env, ...loadPaperEnv() } : process.env;
  const full = paper ? [...argv, '--paper-trading'] : argv;
  if (paper && !env.BITGET_API_KEY) {
    throw new Error('Paper mode requested but demo credentials are not configured in .env');
  }
  const { stdout } = await run('bgc', full, { timeout: 25_000, env });
  return JSON.parse(stdout);
}

export async function bgc(tool, args = [], opts = {}) {
  const argv = Array.isArray(args)
    ? [tool, ...args.flatMap(([k, v]) => [`--${k}`, String(v)])]
    : [tool, ...args.split(' ')];
  return bgcRaw(argv, opts);
}

export async function placeOrder(order, dryRun, { paper = false } = {}) {
  const args = ['order', '--action', 'place'];
  for (const [k, v] of Object.entries(order)) args.push(`--${k}`, String(v));
  if (dryRun) args.push('--dry-run');
  return bgcRaw(args, { paper });
}
