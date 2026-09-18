// Frozen Mark — action engine + human gate (T6)
// Proposal card -> human approval -> execution via agentic account.
// Fixed action vocabulary: cut_perp | sell_rtoken | add_usdt | stand_down.
// Up-wedge rule: a proposal may only reduce exposure or add collateral —
// weekend prints never increase leverage. Every proposal AND outcome is
// logged to data/decisions.jsonl (stand-downs included — that's the
// classifier-discipline evidence).

import { appendFile, mkdir } from 'node:fs/promises';
import { placeOrder } from './lib/bgc.mjs';

const DATA_DIR = new URL('../data/', import.meta.url).pathname;
const DECISIONS = DATA_DIR + 'decisions.jsonl';

const SIZE_FRACTION = { small: 0.2, medium: 0.4, large: 0.6 };

// Build an action card from a wedge state + classification + book.
// Returns null when there's nothing defensible to do.
export function propose(wedge, cls, book) {
  const frac = SIZE_FRACTION[cls.size_hint] ?? SIZE_FRACTION.medium;
  const orders = [];
  let instruction = null;

  if (cls.action === 'cut_perp') {
    // Largest perp liability by notional, reduceOnly.
    let target = null, notional = 0;
    for (const [key, qty] of Object.entries(book)) {
      if (!key.endsWith('_PERP')) continue;
      const sym = key.replace('_PERP', '');
      const mark = wedge.cryptoMark?.[sym] ?? wedge.mark?.[sym];
      const n = Math.abs(Number(qty)) * (mark ?? 0);
      if (n > notional) { notional = n; target = { sym, qty: Number(qty) }; }
    }
    if (!target) return null;
    const cutQty = Math.abs(target.qty) * frac;
    orders.push({
      category: 'USDT-FUTURES', symbol: target.sym,
      side: target.qty > 0 ? 'sell' : 'buy',
      posSide: target.qty > 0 ? 'long' : 'short',
      orderType: 'market', qty: roundQty(cutQty), reduceOnly: 'yes'
    });
    instruction = `cut ${target.sym} perp ${(frac * 100).toFixed(0)}% (reduceOnly)`;
  } else if (cls.action === 'sell_rtoken') {
    for (const [key, qty] of Object.entries(book)) {
      if (key === 'USDT' || key.endsWith('_PERP')) continue;
      const q = Number(qty) * frac;
      if (q <= 0) continue;
      orders.push({ category: 'SPOT', symbol: key, side: 'sell', orderType: 'market', qty: roundQty(q) });
    }
    if (!orders.length) return null;
    instruction = `sell ${(frac * 100).toFixed(0)}% of rToken collateral`;
  } else if (cls.action === 'add_usdt') {
    instruction = 'add USDT collateral — manual main-account transfer required';
  } else {
    instruction = 'stand down';
  }

  return {
    ts: new Date().toISOString(),
    class: cls.class, confidence: cls.confidence, rationale: cls.rationale,
    action: cls.action, instruction, orders,
    preWedge: { official: wedge.official, live: wedge.live, wedge: wedge.wedge },
    model: cls.model ?? cls.source ?? 'unknown'
  };
}

// Up-wedge guard: reject any card whose orders increase liability or leverage.
export function violatesUpwedge(card) {
  for (const o of card.orders) {
    if (o.category !== 'SPOT' && o.reduceOnly !== 'yes') return true; // any non-reduceOnly perp order adds exposure
    if (o.category === 'SPOT' && o.side === 'buy') return true;        // buying spot on weekend prints = borrow more
  }
  return false;
}

export async function execute(card, { execute = false } = {}) {
  if (violatesUpwedge(card)) {
    const rec = { ts: new Date().toISOString(), type: 'rejected_upwedge', card };
    await appendFile(DECISIONS, JSON.stringify(rec) + '\n');
    return { status: 'rejected', reason: 'up-wedge rule: order would increase exposure' };
  }
  if (!card.orders.length) {
    const rec = { ts: new Date().toISOString(), type: 'stand_down', card };
    await appendFile(DECISIONS, JSON.stringify(rec) + '\n');
    return { status: 'stand_down_logged' };
  }

  // Phase 1: dry-run everything, always.
  const dry = [];
  for (const o of card.orders) {
    dry.push({ order: o, result: await placeOrder(o, true) });
  }
  if (!execute) {
    const rec = { ts: new Date().toISOString(), type: 'proposal_dry_run', card, dry };
    await appendFile(DECISIONS, JSON.stringify(rec) + '\n');
    return { status: 'awaiting_approval', dry };
  }

  // Phase 2: live, only after explicit approval flag.
  const fills = [];
  for (const o of card.orders) {
    try {
      fills.push({ order: o, result: await placeOrder(o, false) });
    } catch (e) {
      fills.push({ order: o, error: String(e).slice(0, 300) });
    }
  }
  const rec = { ts: new Date().toISOString(), type: 'executed', card, fills };
  await appendFile(DECISIONS, JSON.stringify(rec) + '\n');
  return { status: 'executed', fills };
}

function roundQty(q) {
  // Bitget precision varies by symbol; 6dp is safe for our sizes.
  return Number(q.toFixed(6));
}

// CLI demo: synthetic wedge + classification -> proposal -> dry-run.
if (process.argv[1]?.endsWith('engine.mjs')) {
  await mkdir(DATA_DIR, { recursive: true });
  const book = { RNVDAUSDT: 45, USDT: 3000, BTCUSDT_PERP: 0.25 };
  const wedge = { official: 2.41, live: 1.34, wedge: 44, cryptoMark: { BTCUSDT: 78000 } };
  const cls = { class: 'crypto_bleed', confidence: 0.81, rationale: 'synthetic demo', action: 'cut_perp', size_hint: 'medium' };
  const card = propose(wedge, cls, book);
  console.log('CARD:', JSON.stringify(card, null, 2));
  console.log('RESULT:', JSON.stringify(await execute(card, { execute: false }), null, 2).slice(0, 1200));
}
