// Bitget demo-environment REST client (v2 classic futures + spot reads).
// The Agent CLI speaks v3 UTA only; the demo account runs classic wallets,
// so paper mode signs v2 calls directly with the demo key + paptrading header.
// Everything here hits Bitget's real demo engine — virtual funds, real fills.
import { createHmac } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ENV_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env');
const BASE = 'https://api.bitget.com';

let creds;
function loadCreds() {
  if (creds !== undefined) return creds;
  const vars = {};
  if (existsSync(ENV_PATH)) {
    for (const line of readFileSync(ENV_PATH, 'utf8').split('\n')) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      if (m) vars[m[1]] = m[2].trim();
    }
  }
  const { BITGET_PAPER_API_KEY, BITGET_PAPER_SECRET_KEY, BITGET_PAPER_PASSPHRASE } = vars;
  creds = BITGET_PAPER_API_KEY && BITGET_PAPER_SECRET_KEY && BITGET_PAPER_PASSPHRASE
    ? { key: BITGET_PAPER_API_KEY, secret: BITGET_PAPER_SECRET_KEY, passphrase: BITGET_PAPER_PASSPHRASE }
    : null;
  return creds;
}

export function paperReady() {
  return loadCreds() !== null;
}

export async function paperReq(path, { method = 'GET', body } = {}) {
  const c = loadCreds();
  if (!c) throw new Error('paper credentials not configured in .env');
  const bodyJson = body ? JSON.stringify(body) : '';
  const ts = Date.now().toString();
  const sign = createHmac('sha256', c.secret).update(ts + method + path + bodyJson).digest('base64');
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'ACCESS-KEY': c.key, 'ACCESS-SIGN': sign, 'ACCESS-PASSPHRASE': c.passphrase,
      'ACCESS-TIMESTAMP': ts, 'Content-Type': 'application/json', locale: 'en-US',
      paptrading: '1'
    },
    body: bodyJson || undefined
  });
  const json = await res.json();
  if (json.code !== '00000') {
    throw new Error(`Bitget demo ${json.code}: ${json.msg}`);
  }
  return json.data;
}

// Demo futures account row for a product type.
export async function paperAccount(productType = 'USDT-FUTURES') {
  const rows = await paperReq(`/api/v2/mix/account/accounts?productType=${productType}`);
  return rows?.[0] ?? null;
}

// All open demo perp positions for a product type.
export async function paperPositions(productType = 'USDT-FUTURES', marginCoin = 'USDT') {
  return paperReq(`/api/v2/mix/position/all-position?productType=${productType}&marginCoin=${marginCoin}`);
}

// Place a demo perp order. Maps our order model to v2 params:
// hedge-mode account -> posSide + tradeSide required (verified live 18 Sep 2026:
// orders without tradeSide get 40774, with it they fill).
// order: { symbol, side, posSide, qty, orderType='market', reduceOnly }
export async function paperPlaceOrder(o) {
  const body = {
    symbol: o.symbol,
    productType: 'USDT-FUTURES',
    marginMode: 'crossed',
    marginCoin: 'USDT',
    size: String(o.qty),
    side: o.side,
    orderType: o.orderType ?? 'market',
    posSide: o.posSide,
    tradeSide: o.reduceOnly === 'yes' ? 'close' : 'open'
  };
  if (!body.posSide) delete body.posSide;
  return paperReq('/api/v2/mix/order/place-order', { method: 'POST', body });
}

// Close a demo position. Verified 18 Sep 2026: the demo engine rejects
// tradeSide:'close' on place-order with 22002 for every param variant —
// the only close path is flash close-positions, which closes the WHOLE
// position on that side. Fractional cut semantics are not available on demo;
// callers must note fills as full closes.
export async function paperClosePosition({ symbol, holdSide = 'long', marginCoin = 'USDT' }) {
  return paperReq('/api/v2/mix/order/close-positions', {
    method: 'POST',
    body: { symbol, productType: 'USDT-FUTURES', holdSide, marginCoin }
  });
}

// Demo spot wallet balances (virtual funds list).
export async function paperSpotAssets() {
  return paperReq('/api/v2/spot/account/assets');
}

// Current demo book in the margin-computer's model:
//   { USDT: futuresEquity, "<SYM>_PERP": signedQty }
// rToken collateral is NOT here — demo doesn't list rTokens; that leg is
// simulated in data/book.json and merged upstream.
export async function paperBook() {
  const [acct, positions] = await Promise.all([paperAccount(), paperPositions()]);
  const book = { USDT: Number(acct?.accountEquity ?? 0) };
  for (const p of positions ?? []) {
    const qty = Number(p.total ?? p.available ?? 0);
    if (!qty) continue;
    const sign = (p.holdSide ?? '').toLowerCase() === 'short' ? -1 : 1;
    book[`${p.symbol}_PERP`] = sign * qty;
  }
  return { book, account: acct, positions: positions ?? [] };
}
