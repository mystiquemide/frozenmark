# Frozen Mark — Architecture

Status: v1.0, Phase 2. Constraints verified against live Bitget API 18 Sep 2026.

## System shape

One process, five modules, one loop. Node.js (SDK 3.3.0 already installed; the OAuth credential lives at `~/.bitget/oauth_token.json`).

```
market-data  ─┐
account-reader ┼─> margin-computer ─> wedge-state ─> qwen-classifier ─> action-engine ─> bgc order
snapshot-log ──┘        │                                   │                ^
                        └──────────────> Wedge UI <─────────┘                │
                                              └──────── human approve ───────┘
```

## Modules

### 1. market-data (public, no auth)

Polls via `bgc market` verbs on an interval (60s steady, 5s during wedge events):

- `orderbook` on rToken symbols -> depth-adjusted mid (live clock). Never last-trade — rToken weekend books are thin and last-print is garbage.
- `candles --interval 1H` on rToken symbols -> last extended-session close = **frozen index proxy**. The frozen index is NOT a published field; it is derived.
- `tickers` / `mark` on the crypto liability side (BTC/ETH perp or spot).
- `discountRate` per rToken coin -> haircut tiers (public: 0.95 under $500k tiering to 0 at $50M+).
- `indexComponents` on the perp symbol -> 5-source composite health check (Pyth, Hyperliquid, Massive, Intrinio, Binance).

### 2. account-reader (authenticated)

- `bgc account_overview` -> `accountEquity`, `mgnRatio`, `positionMgnRatio`, `assets[]` (balances incl. rToken holdings), settings.
- `bgc position --action info` -> crypto perp exposure, size, unrealised PnL.
- Verified account state: UTA, `accountMode:"unified"`, `assetMode:"multi_assets"` (rToken collateral counts), `holdMode:"hedge_mode"`.
- Open question pending funding: whether `assets[]` exposes per-asset collateral composition fields. If not, collateral = rToken balance x derived index x public haircut — same math Bitget publishes.

### 3. margin-computer

Two numbers per tick:

- **Official margin** = Bitget's reported `mgnRatio` when present; else recomputed as (frozen index x haircut + crypto equity) / position margin requirement.
- **True margin** = identical formula, rToken valued at live depth-adjusted mid instead of frozen index.
- **Wedge** = official - true, in ratio points and %. Persist every tick.

Hard rule (up-wedge): weekend prints never increase computed borrow capacity. The wedge only ever tightens the book.

### 4. qwen-classifier (sponsor, load-bearing)

Alibaba Cloud Qwen (DashScope OpenAI-compatible endpoint). Input: wedge state, book state, recent rToken/perp candles, weekend news headlines (bitget-signal skills or public feeds). Output: one of four wedge classes + rationale + confidence:

| Class | Meaning | Default action |
|---|---|---|
| `crypto_bleed` | Liabilities falling, collateral genuinely frozen | Cut perp / add USDT |
| `air_pocket` | Thin weekend rToken book mispricing collateral | Stand down (depth too thin to trust) |
| `correlated_dump` | Both clocks falling | Cut perp, larger size |
| `halt_or_stale` | Feeds disagreeing beyond sanity bounds | Stand down, flag data |

This is the LLM-as-decision-maker the track requires: same divergence, different action per class. A pure-threshold version fires on noise; the classifier is what makes it a trader.

### 5. action-engine

Proposal card -> human approval -> `bgc order --action place` (dry-run first, then live on the agentic account only). Action vocabulary is fixed and small:

- `cut_perp` — reduceOnly order on the crypto perp
- `sell_rtoken` — spot sell on the rToken holding
- `add_usdt` — prompt only (funding is main-account manual, agent can't touch it)
- `stand_down` — logged, no order

Every decision (action or stand-down) is logged with the full wedge state. The stand-down log is a feature, not absence.

### 6. twin-tracker

The control book: identical starting composition (rToken collateral + crypto perp), no actions ever. Tracked via a second agentic account if funding allows, else simulated on the same public marks with the frozen-index formula — labeled as such. Its `mgnRatio` trajectory is the counterfactual. If it liquidates or breaches, that's the hero frame.

### 7. snapshot-log

JSONL append-only, one line per tick + one per event (classification, proposal, approval, fill, stand-down). This IS the form's validation-data section and the README's proof images. Runs on public data only — no auth needed — so it starts before the account is funded.

## Data flow per tick

1. market-data pulls rToken book, candles, crypto marks, discount table.
2. account-reader pulls equity, positions, official `mgnRatio`.
3. margin-computer emits official / true / wedge.
4. wedge > threshold OR class change -> qwen-classifier runs.
5. action-engine writes a proposal card (or stand-down).
6. Human approves -> order placed via agentic account; fill logged.
7. snapshot-log records everything either way.

## Failure + edge handling

- Feed sanity: if rToken mid diverges >2% from perp index composite, mark book thin -> classifier gets `thin_book` flag -> biases to `air_pocket`.
- Weekend limit-order band: rToken weekend orders are banded ~±20% of reference; action-engine prices sells inside the band or doesn't propose them.
- Session-switch auto-cancel: weekend resting limits get canceled at session switch — engine never rests weekend orders across the boundary.
- OAuth expiry: `get_auth_status` checked on loop start; on failure the loop degrades to public-data-only (wedge still computed, actions disabled).
- Never invent the frozen index: derived proxy is labeled `derived` in every artifact. If Bitget later exposes the field, swap the source, keep the label honest.

## Infra decisions

- Language: Node.js 20+ (matches SDK, no translation layer).
- Storage: JSONL + SQLite for queryable wedge history; no server DB.
- UI: single static page served locally, polling the snapshot log — no framework, no build step beyond the page.
- Repo hygiene: memory.md / docs internal files gitignored before first commit; README is the judge surface.
