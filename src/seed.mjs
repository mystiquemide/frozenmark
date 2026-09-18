// Frozen Mark — book seeder (T4)
// Seeds the demo book on the agentic account: rToken collateral + a crypto perp.
// Two-phase: dry-run preview always prints first; real orders only fire with
// --execute AND are logged to data/fills.jsonl.
// Usage:
//   node src/seed.mjs                          # dry-run preview only
//   node src/seed.mjs --execute                # live orders on the agentic account
//   node src/seed.mjs --book '{"buys":[{"symbol":"RNVDAUSDT","usd":500}],"perps":[{"symbol":"BTCUSDT","posSide":"long","qty":0.01}]}'

import { execFile } from 'node:child_process';
import { appendFile, mkdir } from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const DATA_DIR = new URL('../data/', import.meta.url).pathname;
const FILLS = DATA_DIR + 'fills.jsonl';

const EXECUTE = process.argv.includes('--execute');
const bookArg = process.argv.indexOf('--book');
const BOOK = bookArg > -1 ? JSON.parse(process.argv[bookArg + 1]) : {
  buys: [{ symbol: 'RNVDAUSDT', usd: 500 }],
  perps: [{ symbol: 'BTCUSDT', posSide: 'long', qty: 0.01 }]
};

async function bgc(args) {
  const { stdout } = await run('bgc', args, { timeout: 25_000 });
  return JSON.parse(stdout);
}

async function place(order, dryRun) {
  const args = ['order', '--action', 'place'];
  for (const [k, v] of Object.entries(order)) args.push(`--${k}`, String(v));
  if (dryRun) args.push('--dry-run');
  return bgc(args);
}

async function main() {
  await mkdir(DATA_DIR, { recursive: true });
  const plan = [];

  for (const b of BOOK.buys) {
    plan.push({
      leg: 'rtoken_collateral',
      note: 'qty is quote USD on market buy',
      order: { category: 'SPOT', symbol: b.symbol, side: 'buy', orderType: 'market', qty: b.usd }
    });
  }
  for (const p of BOOK.perps) {
    plan.push({
      leg: 'crypto_perp',
      order: { category: 'USDT-FUTURES', symbol: p.symbol, side: p.posSide === 'short' ? 'sell' : 'buy', posSide: p.posSide, orderType: 'market', qty: p.qty }
    });
  }

  console.log(`=== PHASE 1: dry-run (${plan.length} orders) ===`);
  for (const step of plan) {
    const r = await place(step.order, true);
    console.log(step.leg, JSON.stringify(r.data?.wouldSend ?? r.data ?? r));
    step.dryRun = r;
  }

  if (!EXECUTE) {
    console.log('\nDry-run only. Re-run with --execute to place real orders on the agentic account.');
    return;
  }

  console.log('\n=== PHASE 2: EXECUTE on agentic account ===');
  for (const step of plan) {
    try {
      const r = await place(step.order, false);
      const fill = { ts: new Date().toISOString(), leg: step.leg, order: step.order, result: r.data ?? r };
      await appendFile(FILLS, JSON.stringify(fill) + '\n');
      console.log(step.leg, 'FILLED', JSON.stringify(fill.result).slice(0, 300));
    } catch (e) {
      const err = { ts: new Date().toISOString(), leg: step.leg, order: step.order, error: String(e).slice(0, 300) };
      await appendFile(FILLS, JSON.stringify(err) + '\n');
      console.log(step.leg, 'FAILED', err.error);
    }
  }
}

await main();
