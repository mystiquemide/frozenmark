// Frozen Mark — wedge server + UI (T8)
// Serves the one-screen Wedge UI and a JSON state endpoint polled every 5s.
// GET /          -> public/index.html
// GET /api/state -> latest wedge, twin, classification, pending card, history
// POST /api/approve -> human gate. Executes ONLY when FROZENMARK_LIVE=1 is set;
//                      otherwise records the approval and runs the dry path.
// POST /api/standdown -> logs a stand-down decision.
// Usage: node src/serve.mjs [--port 3939]

import { createServer } from 'node:http';
import { readFile, appendFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { classify } from './classifier.mjs';
import { propose, execute } from './engine.mjs';

const DATA_DIR = new URL('../data/', import.meta.url).pathname;
const LOG = DATA_DIR + 'snapshots.jsonl';
const DECISIONS = DATA_DIR + 'decisions.jsonl';
const HTML_PATH = new URL('../public/index.html', import.meta.url).pathname;
const PORT = Number(process.argv[process.argv.indexOf('--port') + 1]) || 3939;
const LIVE = process.env.FROZENMARK_LIVE === '1';
const WEDGE_FIRE = 5;          // % wedge that triggers classification
const RECLASSIFY_DELTA = 2;    // reclassify when wedge moved this much

let lastClassifiedWedge = null;
let lastClassification = null;
let pendingCard = null;

async function tailLines(path, n) {
  try {
    const raw = await readFile(path, 'utf8');
    const lines = raw.trim().split('\n').filter(Boolean);
    return lines.slice(-n).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

async function state() {
  const [latest] = await tailLines(LOG, 1);
  const hist = await tailLines(LOG, 120);
  const history = hist.map(h => ({ ts: h.ts, w: h.wedge?.wedge ?? 0 })).filter(h => h.w != null);
  const wedge = latest?.wedge ?? null;
  const twin = latest?.twin ?? null;

  // Classify when the wedge crosses the fire threshold and has moved enough
  // since the last run — Qwen isn't a per-poll function, it's per-event.
  if (wedge && Math.abs(wedge.wedge ?? 0) >= WEDGE_FIRE) {
    if (!lastClassification || Math.abs((wedge.wedge ?? 0) - (lastClassifiedWedge ?? 0)) >= RECLASSIFY_DELTA) {
      lastClassification = await classify(wedge);
      lastClassifiedWedge = wedge.wedge;
      pendingCard = propose(wedge, lastClassification, latest?.book ?? {});
      if (pendingCard && latest?.wedge?.bookType === 'paper-seeded') pendingCard.venue = 'paper';
    }
  }

  return {
    ts: latest?.ts ?? null,
    freezeActive: wedge?.freezeActive ?? false,
    bookType: wedge?.bookType ?? 'reference',
    wedge: wedge ? { official: wedge.official, live: wedge.live, wedge: wedge.wedge, equityOfficial: wedge.equityOfficial, equityTrue: wedge.equityTrue, source: wedge.frozen?.RNVDAUSDT?.source } : null,
    twin: twin ? { official: twin.official, live: twin.live, wedge: twin.wedge } : null,
    classification: lastClassification,
    card: pendingCard && pendingCard.status !== 'consumed' ? pendingCard : null,
    history,
    mode: LIVE ? 'LIVE' : 'PAPER'
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && url.pathname === '/') {
    const html = await readFile(HTML_PATH, 'utf8').catch(() => '<h1>index.html missing</h1>');
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(html);
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/state') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(await state()));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/approve') {
    if (!pendingCard) { res.writeHead(409).end('no pending card'); return; }
    const result = await execute(pendingCard, { execute: LIVE });
    const rec = { ts: new Date().toISOString(), type: LIVE ? 'human_approved_live' : 'human_approved_dry', result };
    await appendFile(DECISIONS, JSON.stringify(rec) + '\n');
    pendingCard = null;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/standdown') {
    const rec = { ts: new Date().toISOString(), type: 'human_stand_down', card: pendingCard };
    await appendFile(DECISIONS, JSON.stringify(rec) + '\n');
    pendingCard = null;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
    return;
  }
  res.writeHead(404).end('not found');
});

await mkdir(DATA_DIR, { recursive: true });
server.listen(PORT, '127.0.0.1', () => console.log(`wedge ui -> http://127.0.0.1:${PORT} (${LIVE ? 'LIVE' : 'PAPER'})`));
