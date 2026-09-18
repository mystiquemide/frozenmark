// Shared bgc invocation helper — spawns the Bitget Agent CLI and parses JSON.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function bgc(tool, args = []) {
  const argv = Array.isArray(args)
    ? [tool, ...args.flatMap(([k, v]) => [`--${k}`, String(v)])]
    : [tool, ...args.split(' ')];
  const { stdout } = await run('bgc', argv, { timeout: 25_000 });
  return JSON.parse(stdout);
}

export async function bgcRaw(argv) {
  const { stdout } = await run('bgc', argv, { timeout: 25_000 });
  return JSON.parse(stdout);
}

export async function placeOrder(order, dryRun) {
  const args = ['order', '--action', 'place'];
  for (const [k, v] of Object.entries(order)) args.push(`--${k}`, String(v));
  if (dryRun) args.push('--dry-run');
  return bgcRaw(args);
}
