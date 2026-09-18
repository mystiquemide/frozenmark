// Frozen Mark — margin computer (T2)
// Reads the snapshot log, derives the frozen index (last extended-session close),
// computes official vs true margin for a book, emits wedge state.
// Usage: node src/margin.mjs [--book '{"RNVDAUSDT":45,"BTCUSDT_PERP":-0.2,"USDT":3000}']
//
// Book model: { "<RTOKEN>": qty held as collateral, "<SYMBOL>_PERP": signed perp
// qty (negative = short liability), "USDT": cash equity }.
// Margin ratio convention matches Bitget's mgnRatio: equity / maintenance margin.

import { readFile } from 'node:fs/promises';

const LOG_PATH = new URL('../data/snapshots.jsonl', import.meta.url).pathname;

// US extended session ends 20:00 ET = Sat 00:00 UTC (EDT). The collateral index
// freezes there and thaws at Monday's reopen (~13:30 UTC, 9:30 ET).
// Outside that window there IS no frozen index — collateral marks live.
const THAW_OFFSET_MS = 61.5 * 3600 * 1000; // Sat 00:00 UTC -> Mon 13:30 UTC

export function freezeWindow(now = new Date()) {
  const d = new Date(now);
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  // most recent Saturday 00:00 UTC at or before now
  const daysBack = (day + 1) % 7;
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - daysBack, 0, 0, 0);
  const end = start + THAW_OFFSET_MS;
  const t = d.getTime();
  return { start, end, active: t >= start && t < end };
}

export function deriveFrozenIndex(candles, boundaryTs) {
  // candles: [{ts, c}] ascending. Last close strictly before boundary.
  const pre = candles.filter(k => k.ts < boundaryTs).sort((a, b) => a.ts - b.ts);
  return pre.length ? { price: pre[pre.length - 1].c, closeTs: pre[pre.length - 1].ts, source: 'derived' } : null;
}

export function haircutFor(coinTiers, usdValue) {
  if (!coinTiers?.length) return 0;
  // tiers: [{start, rate}] ascending by start. Rate applies for value >= start
  // until the next tier's start. Last matching tier wins.
  let rate = coinTiers[0].rate;
  for (const t of coinTiers) if (usdValue >= t.start) rate = t.rate;
  return rate;
}

export function computeWedge(snapshot, book, window) {
  const frozen = {};
  let collateralOfficial = 0, collateralTrue = 0, cash = Number(book.USDT ?? 0);
  for (const [sym, qtyRaw] of Object.entries(book)) {
    if (sym === 'USDT' || sym.endsWith('_PERP')) continue;
    const qty = Number(qtyRaw);
    const snap = snapshot.rtokens?.[sym];
    if (!snap || snap.error) continue;
    const coin = 'r' + sym.replace(/^R/, '').replace(/USDT$/, ''); // RNVDAUSDT -> rNVDA
    const livePx = snap.depthMid ?? snap.mid;
    // Inside the freeze window the index is pinned to the last pre-freeze close.
    // Outside it, collateral marks live and there is no wedge.
    const f = window.active ? deriveFrozenIndex(snap.candles ?? [], window.start) : null;
    const frozenPx = window.active ? (f?.price ?? livePx) : livePx;
    if (!frozenPx || !livePx) continue;
    const tiers = snapshot.haircuts?.[coin];
    const hOfficial = haircutFor(tiers, qty * frozenPx);
    const hTrue = haircutFor(tiers, qty * livePx);
    collateralOfficial += qty * frozenPx * hOfficial;
    collateralTrue += qty * livePx * hTrue;
    frozen[sym] = {
      frozenPx, livePx, closeTs: f?.closeTs ?? null,
      haircutOfficial: hOfficial, haircutTrue: hTrue,
      source: window.active ? (f ? 'derived' : 'fallback-live') : 'live-session'
    };
  }
  // liabilities: perp maintenance margin proxy = |qty| * mark * mmr
  // USDT perp MMR on majors ~0.5-1%; use positionTier later. v1: 1% flat.
  let mmrRequirement = 0, perpNotional = 0;
  for (const [key, qtyRaw] of Object.entries(book)) {
    if (!key.endsWith('_PERP')) continue;
    const sym = key.replace('_PERP', '');
    const mark = snapshot.crypto?.[sym]?.mark ?? snapshot.crypto?.[sym]?.last;
    if (!mark) continue;
    const qty = Math.abs(Number(qtyRaw));
    perpNotional += qty * mark;
    mmrRequirement += qty * mark * 0.01;
  }
  const equityOfficial = cash + collateralOfficial;
  const equityTrue = cash + collateralTrue;
  const ratio = e => mmrRequirement > 0 ? e / mmrRequirement : null;
  const official = ratio(equityOfficial), live = ratio(equityTrue);
  return {
    ts: snapshot.ts,
    freezeStart: new Date(window.start).toISOString(),
    freezeActive: window.active,
    official: official && Number(official.toFixed(4)),
    live: live && Number(live.toFixed(4)),
    wedge: official && live ? Number(((official - live) / official * 100).toFixed(2)) : null,
    equityOfficial: Number(equityOfficial.toFixed(2)), equityTrue: Number(equityTrue.toFixed(2)),
    mmrRequirement: Number(mmrRequirement.toFixed(2)), perpNotional: Number(perpNotional.toFixed(2)),
    frozen, cash
  };
}

// CLI demo: compute wedge for a nominal book on the latest snapshot
if (process.argv[1]?.endsWith('margin.mjs')) {
  const bookArg = process.argv.indexOf('--book');
  const book = bookArg > -1 ? JSON.parse(process.argv[bookArg + 1]) : { RNVDAUSDT: 45, USDT: 3000, BTCUSDT_PERP: 0.25 };
  const raw = await readFile(LOG_PATH, 'utf8');
  const lines = raw.trim().split('\n');
  const snapshot = JSON.parse(lines[lines.length - 1]);
  const window_ = freezeWindow(new Date(snapshot.ts));
  const out = computeWedge(snapshot, book, window_);
  console.log(JSON.stringify({ book, ...out }, null, 2));
}
