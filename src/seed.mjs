// Frozen Mark — book seeder (T4)
// Seeds the demo book: rToken collateral + a crypto perp.
// Two-phase: dry-run preview always prints first; real orders only fire with
// --execute AND are logged to data/fills.jsonl.
// Usage:
//   node src/seed.mjs                          # dry-run preview only (live OAuth account)
//   node src/seed.mjs --execute                # live orders on the agentic account
//   node src/seed.mjs --paper                  # Bitget demo env: real perp fill,
//                                              # rToken leg simulated (demo lists no rTokens)
//   node src/seed.mjs --book '{"buys":[{"symbol":"RNVDAUSDT","usd":500}],"perps":[{"symbol":"BTCUSDT","posSide":"long","qty":0.01}]}'
//
// Paper mode writes data/book.json — the persisted simulated collateral leg:
//   { venue:'paper', rtoken:{SYM:qty}, cashSim:0, cashAtSeed, seededAt }
// The perp leg is a REAL fill on the Bitget demo engine (virtual funds).

import { execFile } from 'node:child_process';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { paperPlaceOrder, paperAccount, paperPositions, paperReady } from './lib/paper.mjs';

const run = promisify(execFile);
const DATA_DIR = new URL('../data/', import.meta.url).pathname;
const FILLS = DATA_DIR + 'fills.jsonl';
const BOOK_PATH = DATA_DIR + 'book.json';

const EXECUTE = process.argv.includes('--execute');
const PAPER = process.argv.includes('--paper');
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

async function liveMid(symbol) {
  const r = await bgc(['market', '--action', 'orderbook', '--category', 'SPOT', '--symbol', symbol]);
  const b = r.data ?? r;
  const bid = Number(b.b?.[0]?.[0]), ask = Number(b.a?.[0]?.[0]);
  return bid && ask ? (bid + ask) / 2 : null;
}

async function seedPaper() {
  if (!paperReady()) { console.log('paper credentials missing in .env'); return; }
  await mkdir(DATA_DIR, { recursive: true });
  const acct = await paperAccount();
  console.log(`demo futures equity: ${acct?.accountEquity} USDT available: ${acct?.available}`);

  const seeded = { venue: 'paper', rtoken: {}, cashSim: 0, cashAtSeed: Number(acct?.accountEquity ?? 0), seededAt: new Date().toISOString(), legs: [] };

  // rToken collateral leg — simulated. Bitget demo lists no rTokens (verified);
  // we book the intended qty at the live public mid and label it simulated.
  for (const b of BOOK.buys) {
    const mid = await liveMid(b.symbol);
    const qty = mid ? Number((b.usd / mid).toFixed(6)) : 0;
    seeded.rtoken[b.symbol] = (seeded.rtoken[b.symbol] ?? 0) + qty;
    seeded.legs.push({ leg: 'rtoken_collateral', symbol: b.symbol, usd: b.usd, qty, refMid: mid, simulated: true });
    console.log(`SIMULATED rToken leg: ${qty} ${b.symbol} @ ${mid} (${b.usd} USD)`);
  }

  // Perp leg — REAL order on the demo engine.
  for (const p of BOOK.perps) {
    const order = { symbol: p.symbol, side: p.posSide === 'short' ? 'sell' : 'buy', posSide: p.posSide, qty: p.qty, orderType: 'market' };
    try {
      const r = await paperPlaceOrder(order);
      const fill = { ts: new Date().toISOString(), venue: 'paper', leg: 'crypto_perp', order, result: r };
      await appendFile(FILLS, JSON.stringify(fill) + '\n');
      seeded.legs.push({ leg: 'crypto_perp', symbol: p.symbol, qty: p.qty, posSide: p.posSide, orderId: r?.orderId ?? r });
      console.log(`REAL demo fill: ${p.posSide} ${p.qty} ${p.symbol} orderId=${r?.orderId ?? '?'}`);
    } catch (e) {
      const err = { ts: new Date().toISOString(), venue: 'paper', leg: 'crypto_perp', order, error: String(e).slice(0, 300) };
      await appendFile(FILLS, JSON.stringify(err) + '\n');
      console.log(`perp leg FAILED: ${err.error}`);
    }
  }

  // Freeze the twin: full book composition at seed time, never traded.
  // rToken legs are simulated; perps are the live demo positions right now.
  const seedPositions = await paperPositions().catch(() => []);
  const twinBook = { USDT: Number(acct?.accountEquity ?? 0), ...seeded.rtoken };
  for (const p of seedPositions ?? []) {
    const qty = Number(p.total ?? 0);
    if (qty) twinBook[`${p.symbol}_PERP`] = (p.holdSide === 'short' ? -1 : 1) * qty;
  }
  seeded.twinBook = twinBook;

  await writeFile(BOOK_PATH, JSON.stringify(seeded, null, 2) + '\n');
  console.log(`book.json written: ${JSON.stringify(seeded.rtoken)} + cashAtSeed=${seeded.cashAtSeed} twin=${JSON.stringify(twinBook)}`);
}

async function main() {
  if (PAPER) return seedPaper();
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
