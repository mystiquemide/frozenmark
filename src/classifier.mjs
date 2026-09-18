// Frozen Mark — wedge classifier (T5)
// Qwen classifies the wedge: same divergence, different action per class.
// OpenAI-compatible client; defaults to the hackathon's Qwen proxy endpoint.
// Falls back to a rule-based classifier when no API key is configured —
// the delta between rules and Qwen is itself the load-bearing proof.
//
// Env: QWEN_API_KEY (or BITGET_QWEN_API_KEY), QWEN_BASE_URL, QWEN_MODEL.
// Defaults point at the hackathon's Qwen proxy (per the S2 handbook);
// override QWEN_BASE_URL/QWEN_MODEL for a direct DashScope key.

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ENV_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '.env');
const envFile = {};
if (existsSync(ENV_PATH)) {
  for (const line of readFileSync(ENV_PATH, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) envFile[m[1]] = m[2].trim();
  }
}
const env = (k) => process.env[k] || envFile[k] || undefined;

const BASE_URL = env('QWEN_BASE_URL') ?? 'https://hackathon.bitgetops.com/v1';
const MODEL = env('QWEN_MODEL') ?? 'qwen3.6-plus';
const KEY = env('QWEN_API_KEY') ?? env('BITGET_QWEN_API_KEY');

export const CLASSES = ['crypto_bleed', 'air_pocket', 'correlated_dump', 'halt_or_stale'];

const SYSTEM = `You are the wedge classifier for Frozen Mark, a trading agent on Bitget.
A UTA account values rToken collateral on a frozen index (last US extended-session close)
while crypto liabilities mark live. The "wedge" is official margin minus true margin.

Classify the current wedge into exactly one class:
- crypto_bleed: crypto liabilities fell while collateral is genuinely just stale. Actionable.
- air_pocket: the wedge comes from a thin/weekend rToken book mispricing collateral, not real deterioration. Stand down.
- correlated_dump: BOTH collateral and liabilities are falling. Actionable, larger size.
- halt_or_stale: feeds disagree beyond sanity, data looks stale or halted. Stand down.

Return JSON only: {"class": "...", "confidence": 0-1, "rationale": "one sentence", "action": "cut_perp|sell_rtoken|add_usdt|stand_down", "size_hint": "small|medium|large"}`;

function ruleClassify(w) {
  // Deterministic fallback. Uses spread/depth as the thin-book signal and the
  // frozen-vs-live gap as the collateral leg.
  const f = Object.values(w.frozen ?? {})[0] ?? {};
  const thin = (f.livePx && f.frozenPx) ? Math.abs(f.livePx - f.frozenPx) / f.frozenPx : 0;
  const wedge = w.wedge ?? 0;
  const collateralMoved = f.frozenPx ? Math.abs((f.livePx - f.frozenPx) / f.frozenPx) : 0;
  if (wedge <= 0) return { class: 'halt_or_stale', confidence: 0.6, rationale: 'No positive wedge.', action: 'stand_down', size_hint: 'small', source: 'rules' };
  if (thin > 0.05) return { class: 'air_pocket', confidence: 0.7, rationale: `rToken mid moved ${(thin * 100).toFixed(1)}% vs frozen index — thin weekend book, don't trust it.`, action: 'stand_down', size_hint: 'small', source: 'rules' };
  if (collateralMoved > 0.02 && wedge > 10) return { class: 'correlated_dump', confidence: 0.6, rationale: 'Collateral leg and liabilities both deteriorating.', action: 'cut_perp', size_hint: 'large', source: 'rules' };
  return { class: 'crypto_bleed', confidence: 0.65, rationale: 'Collateral static vs frozen mark; wedge from liability side.', action: 'cut_perp', size_hint: 'medium', source: 'rules' };
}

export async function classify(wedgeState, context = {}) {
  if (!KEY) return { ...ruleClassify(wedgeState), source: 'rules-no-key' };
  const user = JSON.stringify({
    wedge: wedgeState,
    market: {
      freezeActive: wedgeState.freezeActive,
      freezeStart: wedgeState.freezeStart
    },
    context
  });
  const resp = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: user }
      ],
      temperature: 0.2,
      response_format: { type: 'json_object' }
    })
  });
  if (!resp.ok) {
    const body = await resp.text();
    return { ...ruleClassify(wedgeState), source: `rules-http-${resp.status}`, qwenError: body.slice(0, 200) };
  }
  const body = await resp.json();
  try {
    const out = JSON.parse(body.choices[0].message.content);
    if (!CLASSES.includes(out.class)) out.class = 'halt_or_stale';
    return { ...out, source: 'qwen', model: MODEL };
  } catch {
    return { ...ruleClassify(wedgeState), source: 'rules-parse-fail', qwenRaw: String(body.choices?.[0]?.message?.content).slice(0, 200) };
  }
}

// CLI: classify the latest snapshot's wedge line
if (process.argv[1]?.endsWith('classifier.mjs')) {
  const { readFile } = await import('node:fs/promises');
  const LOG = new URL('../data/snapshots.jsonl', import.meta.url).pathname;
  const lines = (await readFile(LOG, 'utf8')).trim().split('\n');
  const snap = JSON.parse(lines[lines.length - 1]);
  const wedge = snap.wedge ?? snap;
  console.log(JSON.stringify(await classify(wedge), null, 2));
}
