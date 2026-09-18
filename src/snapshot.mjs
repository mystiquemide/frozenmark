// Frozen Mark — wedge snapshot logger (T1)
// Polls public Bitget market data via bgc and appends one JSONL line per tick.
// Public data only — runs before the account is funded.
// Usage: node src/snapshot.mjs [--interval-ms 60000]

import { execFile } from 'node:child_process';
import { appendFile, mkdir } from 'node:fs/promises';
import { promisify } from 'node:util';
import { computeWedge, freezeWindow } from './margin.mjs';

const run = promisify(execFile);

// Nominal reference book used until the real agentic book is funded.
// Labeled `reference` in every line — swapped for the live book later.
const REFERENCE_BOOK = { RNVDAUSDT: 45, USDT: 3000, BTCUSDT_PERP: 0.25 };
// T7 twin: the control book. Identical starting composition, never acts.
// When the real book is seeded, twin = book composition AT SEED TIME,
// frozen thereafter — the honest counterfactual.
const TWIN_BOOK = { ...REFERENCE_BOOK };

const DATA_DIR = new URL('../data/', import.meta.url).pathname;
const LOG_PATH = DATA_DIR + 'snapshots.jsonl';

const RTOKENS = ['RNVDAUSDT', 'RTSLAUSDT', 'RQQQUSDT', 'RSPYUSDT', 'RAAPLUSDT', 'RMSFTUSDT'];
const CRYPTO = ['BTCUSDT', 'ETHUSDT'];
const INTERVAL_MS = Number(process.argv[process.argv.indexOf('--interval-ms') + 1]) || 60_000;
const DEPTH_NOTIONAL = 10_000; // USD depth used for the depth-adjusted mid
const HAIRCUT_EVERY = 30;      // ticks between discountRate polls

let cachedHaircuts = null;

async function bgc(tool, args) {
  const { stdout } = await run('bgc', [tool, ...args.flatMap(([k, v]) => [`--${k}`, String(v)])], { timeout: 20_000 });
  return JSON.parse(stdout);
}

// Walk one side of the book until DEPTH_NOTIONAL is filled; return the
// volume-weighted price and how much depth was actually available.
function depthPrice(levels, side) {
  let qty = 0, notional = 0;
  for (const [p, q] of levels) {
    const price = Number(p), amount = Number(q);
    if (notional + price * amount <= DEPTH_NOTIONAL) {
      qty += amount; notional += price * amount;
    } else {
      const remain = (DEPTH_NOTIONAL - notional) / price;
      qty += remain; notional += price * remain;
      break;
    }
  }
  return { price: qty ? notional / qty : null, depthUsd: notional };
}

async function readRtoken(symbol) {
  const [book, candles] = await Promise.all([
    bgc('market', [['action', 'orderbook'], ['category', 'SPOT'], ['symbol', symbol]]),
    bgc('market', [['action', 'candles'], ['category', 'SPOT'], ['symbol', symbol], ['interval', '1H'], ['limit', '100']])
  ]);
  const b = book.data ?? book;
  const bids = b.b ?? [];
  const asks = b.a ?? [];
  const bestBid = bids.length ? Number(bids[0][0]) : null;
  const bestAsk = asks.length ? Number(asks[0][0]) : null;
  const mid = bestBid && bestAsk ? (bestBid + bestAsk) / 2 : null;
  const bidAdj = depthPrice(bids);
  const askAdj = depthPrice(asks);
  const depthMid = bidAdj.price && askAdj.price ? (bidAdj.price + askAdj.price) / 2 : mid;
  const rows = candles.data ?? [];
  return {
    symbol, bestBid, bestAsk, mid, depthMid,
    spreadBps: mid && bestBid && bestAsk ? ((bestAsk - bestBid) / mid) * 1e4 : null,
    bidDepthUsd: bidAdj.depthUsd, askDepthUsd: askAdj.depthUsd,
    candles: rows.map(r => Array.isArray(r) ? { ts: Number(r[0]), c: Number(r[4]) } : r)
  };
}

async function readCryptoMark(symbol) {
  const t = await bgc('market', [['action', 'tickers'], ['category', 'USDT-FUTURES'], ['symbol', symbol]]);
  const d = t.data ?? t;
  const row = Array.isArray(d) ? d[0] : (d.data?.[0] ?? d.tickers?.[0] ?? d);
  return { symbol, last: Number(row?.lastPrice ?? NaN), mark: Number(row?.markPrice ?? NaN), index: Number(row?.indexPrice ?? NaN) };
}

async function readHaircuts() {
  const r = await bgc('market', [['action', 'discountRate']]);
  const d = r.data ?? r;
  const rows = Array.isArray(d) ? d : (d.data ?? d.discountRateList ?? []);
  const map = {};
  for (const row of rows) {
    const coin = row.coin;
    if (!coin) continue;
    const tiers = row.list ?? [];
    map[coin] = tiers.map(t => ({ start: Number(t.tierStartValue), rate: Number(t.discountRate) }));
  }
  return map;
}

async function tick(n) {
  const line = { ts: new Date().toISOString(), tick: n };
  try {
    const [rtokens, crypto] = await Promise.all([
      Promise.all(RTOKENS.map(s => readRtoken(s).catch(e => ({ symbol: s, error: String(e).slice(0, 200) })))),
      Promise.all(CRYPTO.map(s => readCryptoMark(s).catch(e => ({ symbol: s, error: String(e).slice(0, 200) }))))
    ]);
    line.rtokens = Object.fromEntries(rtokens.map(r => [r.symbol, r]));
    line.crypto = Object.fromEntries(crypto.map(r => [r.symbol, r]));
    if (n % HAIRCUT_EVERY === 0 || !cachedHaircuts) {
      try { cachedHaircuts = await readHaircuts(); } catch (e) { line.haircutError = String(e).slice(0, 200); }
    }
    line.haircuts = cachedHaircuts;
    try {
      const win = freezeWindow(new Date(line.ts));
      line.wedge = computeWedge(line, REFERENCE_BOOK, win);
      line.wedge.bookType = 'reference';
      line.twin = computeWedge(line, TWIN_BOOK, win);
      line.twin.bookType = 'twin-control';
    } catch (e) {
      line.wedgeError = String(e).slice(0, 200);
    }
  } catch (e) {
    line.error = String(e).slice(0, 300);
  }
  await appendFile(LOG_PATH, JSON.stringify(line) + '\n');
  return line;
}

await mkdir(DATA_DIR, { recursive: true });
console.log(`snapshot logger -> ${LOG_PATH} every ${INTERVAL_MS}ms`);
let n = 0;
for (;;) {
  const t0 = Date.now();
  const line = await tick(n++);
  const nvda = line.rtokens?.RNVDAUSDT;
  console.log(`${line.ts} tick=${n} RNVDA mid=${nvda?.mid?.toFixed(2) ?? 'ERR'} spread=${nvda?.spreadBps?.toFixed(1) ?? '-'}bps BTC=${line.crypto?.BTCUSDT?.last ?? 'ERR'}`);
  const wait = Math.max(0, INTERVAL_MS - (Date.now() - t0));
  await new Promise(r => setTimeout(r, wait));
}
