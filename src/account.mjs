// Frozen Mark — account reader (T3)
// Translates the live agentic account into the book model margin.mjs eats:
//   { "<RTOKEN>": qty held as collateral, "<SYM>_PERP": signed qty, "USDT": cash }
// Verified on the real account 18 Sep 2026: UTA, multi_assets, hedge_mode.
// Field census notes live in memory.md — updated when a funded book populates them.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { paperBook, paperReady } from './lib/paper.mjs';

const run = promisify(execFile);
const BOOK_PATH = new URL('../data/book.json', import.meta.url).pathname;

async function bgc(tool, args) {
  const { stdout } = await run('bgc', [tool, ...args.flatMap(([k, v]) => [`--${k}`, String(v)])], { timeout: 20_000 });
  return JSON.parse(stdout);
}

function numOr(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }

export async function readAccount() {
  const [overview, positions] = await Promise.all([
    bgc('account_overview', []),
    bgc('position', [['action', 'info'], ['category', 'USDT-FUTURES']]).catch(() => null)
  ]);
  const assets = overview?.data?.assets?.data ?? {};
  const book = {};
  const balances = [];

  // Spot/collateral balances -> book entries. rToken coins map to their
  // spot symbol (rNVDA -> RNVDAUSDT); USDT/USDC map to cash.
  for (const a of assets.assets ?? []) {
    const coin = a.coin ?? a.asset;
    const qty = Number(a.available ?? a.equity ?? a.balance ?? 0);
    if (!coin || !qty) continue;
    balances.push({ coin, qty, raw: a });
    if (coin === 'USDT' || coin === 'USDC') book.USDT = (book.USDT ?? 0) + qty;
    else if (coin.startsWith('r')) book[`${coin.toUpperCase()}USDT`] = qty;
    else book[`${coin}USDT_SPOT`] = qty;
  }

  // Perp positions -> signed qty (hedge mode: posSide long/short).
  const posList = positions?.data?.data ?? positions?.data ?? [];
  const posRows = Array.isArray(posList) ? posList : (posList.positions ?? []);
  const perps = [];
  for (const p of posRows) {
    const sym = p.symbol;
    const size = Number(p.total ?? p.holdVolume ?? p.size ?? p.available ?? 0);
    if (!sym || !size) continue;
    const sign = (p.posSide ?? p.holdSide ?? '').toLowerCase() === 'short' ? -1 : 1;
    book[`${sym}_PERP`] = sign * size;
    perps.push({ symbol: sym, size: sign * size, upnl: numOr(p.unrealizedPL ?? p.upnl), raw: p });
  }

  return {
    ts: new Date().toISOString(),
    funded: balances.length > 0 || perps.length > 0,
    book,
    official: {
      accountEquity: numOr(assets.accountEquity),
      mgnRatio: numOr(assets.mgnRatio),
      positionMgnRatio: numOr(assets.positionMgnRatio),
      mmr: numOr(assets.mmr),
      imr: numOr(assets.imr),
      unrealisedPnl: numOr(assets.unrealisedPnl)
    },
    settings: overview?.data?.settings?.data ?? {},
    balances, perps
  };
}

// Paper mode: live Bitget demo account + simulated rToken leg from book.json.
// Demo env doesn't list rTokens (verified 18 Sep 2026), so the collateral leg
// is a labeled simulation; perps and equity are real demo fills/state.
export async function readPaperAccount() {
  const [{ book, account, positions }, seeded] = await Promise.all([paperBook(), readSeededBook()]);
  const balances = [{ coin: 'USDT', qty: Number(account?.accountEquity ?? 0), venue: 'demo-futures' }];
  for (const [sym, qty] of Object.entries(seeded.rtoken)) {
    book[sym] = qty;
    balances.push({ coin: sym, qty, simulated: true, note: 'rToken leg — demo env does not list rTokens' });
  }
  if (seeded.cashSim) book.USDT = Number(book.USDT ?? 0) + seeded.cashSim;
  const perps = positions.map(p => ({
    symbol: p.symbol,
    size: (p.holdSide === 'short' ? -1 : 1) * Number(p.total ?? 0),
    upnl: numOr(p.unrealizedPL),
    liqPx: numOr(p.liquidationPrice),
    raw: p
  }));
  return {
    ts: new Date().toISOString(),
    venue: 'bitget-demo',
    funded: true,
    book,
    official: {
      accountEquity: numOr(account?.accountEquity),
      available: numOr(account?.available),
      unrealisedPnl: numOr(account?.unrealizedPL),
      crossedRiskRate: numOr(account?.crossedRiskRate)
    },
    settings: { accountMode: 'hybrid-classic-demo', venue: 'demo' },
    seededBook: seeded,
    balances, perps
  };
}

export async function readSeededBook() {
  if (!existsSync(BOOK_PATH)) return { rtoken: {}, cashSim: 0 };
  try { return JSON.parse(await readFile(BOOK_PATH, 'utf8')); }
  catch { return { rtoken: {}, cashSim: 0 }; }
}

// Unified entry: paper book when a seeded paper book exists, else live OAuth account.
export async function readBook() {
  if (paperReady() && existsSync(BOOK_PATH)) return readPaperAccount();
  return readAccount();
}

if (process.argv[1]?.endsWith('account.mjs')) {
  const out = await readBook();
  const { balances, perps, ...rest } = out;
  console.log(JSON.stringify({
    ...rest,
    balanceCount: balances.length,
    perpCount: perps.length,
    balances: balances.map(b => ({ coin: b.coin, qty: b.qty })),
    perps: perps.map(p => ({ symbol: p.symbol, size: p.size }))
  }, null, 2));
}
